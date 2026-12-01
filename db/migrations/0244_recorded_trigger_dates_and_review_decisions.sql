-- =============================================================================
-- 0244_recorded_trigger_dates_and_review_decisions.sql
--
-- THE TWO DECISIONS A PERSON MAKES ABOUT A RETENTION, WRITTEN SOMEWHERE A
-- RECOMPUTE CANNOT UNDO.
--
-- The disposal module's whole premise is that a retention runs from a TRIGGER
-- rather than from creation, and 0220 built every piece of that except the two
-- places where the only possible source is a human being:
--
--   1. CLEARING A TRIGGER DATE. SentencingService.setTriggerDate's own docstring
--      says that passing null "puts the record back to awaiting_trigger … the
--      safe direction". It did not. `disposal.recompute` runs two lines later
--      and re-derives every leg through `disposal.auto_trigger_date`, and 502 of
--      the 1,087 shipped class triggers have an automatic source, so on those
--      the cleared date came straight back, inside the same transaction, and
--      the record was due again with nothing on any screen to say so.
--
--      This is the SAME SCAR as migration 0232's safety rule 1, whose fix is
--      written out at length in apps/api/src/disposal/run/disposal-run.sql.ts:
--      holding a record by REMOVING a date does not work, because the next
--      recompute derives it back, so the decision has to be recorded where a
--      recompute reads it rather than where a recompute overwrites it.
--      `trigger_cleared_seqs` is that place, and `disposal.trigger_dates_for`
--      (the one assembler of a sentence's dates) now reads it.
--
--   2. A REVIEW CLASS'S DUE DATE. `disposal.due_is_suppressed` returns NULL
--      unconditionally for a `requires_review` class, which is right: no
--      arithmetic can decide "until administrative or reference use ceases".
--      DISPOSAL.md then says what happens next: "a records officer decides, and
--      recording that decision as a due date is what makes the record
--      disposable." Nothing in the product wrote that date. Sixteen shipped
--      classes carry the flag and every record sentenced to one sat on a
--      read-only list for ever, with re-sentencing onto a different class (a
--      different act, with different evidence) as the only way out.
--
--      `due_on_override` is that decision: a date, with the person, the moment
--      and the reason beside it, honoured by `disposal.recompute` ahead of the
--      arithmetic and PINNED TO THE CLASS IT WAS DECIDED AGAINST. A decision
--      that "this may be destroyed from 2020" was made about one class's words;
--      if anything later moves the record onto another class the override stops
--      applying by itself, whichever code path did the moving.
--
-- WHAT IS DELIBERATELY NOT HERE
-- -----------------------------------------------------------------------------
-- No new arithmetic. `disposal.due_on_multi` is still the only fold and
-- `disposal.due_is_suppressed` is still the only suppression; this file adds one
-- COALESCE in front of the pair and changes nothing behind it. A second formula
-- is how one of the two ends up a year short.
--
-- FORWARD-ONLY AND SAFE ON A POPULATED DATABASE. Both new facts default to
-- "nothing was decided", so every sentence a council already holds computes
-- exactly as it did before this file ran. The closing recompute is there to make
-- that provable rather than assumed.
-- =============================================================================

-- --- 1. The two recorded decisions ------------------------------------------
ALTER TABLE disposal.record_sentence
  ADD COLUMN IF NOT EXISTS trigger_cleared_seqs      int[] NOT NULL DEFAULT '{}'::int[],
  ADD COLUMN IF NOT EXISTS due_on_override           date,
  ADD COLUMN IF NOT EXISTS due_on_override_class_id  uuid,
  ADD COLUMN IF NOT EXISTS due_on_override_by        uuid,
  ADD COLUMN IF NOT EXISTS due_on_override_at        timestamptz,
  ADD COLUMN IF NOT EXISTS due_on_override_reason    text;

COMMENT ON COLUMN disposal.record_sentence.trigger_cleared_seqs IS
  'The class_trigger.seq numbers a person has deliberately cleared. disposal.trigger_dates_for returns NULL for these legs instead of falling back to the legacy column or to disposal.auto_trigger_date, which is what makes "this date was recorded against the wrong record" survive the next recompute. It only ever SUPPRESSES a date, never invents one, so the worst it can do is leave a record awaiting its trigger.';
COMMENT ON COLUMN disposal.record_sentence.due_on_override IS
  'The due date a records officer decided on, for a class where no date can fall due on its own (requires_review). Preferred by disposal.recompute over the arithmetic. NULL on all but a handful of records, which is the normal state.';
COMMENT ON COLUMN disposal.record_sentence.due_on_override_class_id IS
  'The class the review decision was made against. The override is honoured ONLY while the sentence is still on that class: a decision about "until reference use ceases" under one class says nothing about the retention of another, and pinning it here means a resentence, a mapping change or an outcome rule cancels the decision without any of them having to know this column exists.';

/* A recorded decision, or nothing at all. Half of one, a date with no reason or
 * a reason with no date, is a destruction a council could not account for at
 * audit, and this is the one column in the module that can make a record
 * destroyable without any arithmetic agreeing. `due_on_override_by` is allowed
 * to be NULL for the same reason `sentenced_by` is: a migration or a console
 * task has no app user. */
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sentence_due_override_chk') THEN
    ALTER TABLE disposal.record_sentence
      ADD CONSTRAINT sentence_due_override_chk CHECK (
        (due_on_override IS NULL AND due_on_override_class_id IS NULL
         AND due_on_override_at IS NULL AND due_on_override_reason IS NULL)
        OR (due_on_override IS NOT NULL AND due_on_override_class_id IS NOT NULL
            AND due_on_override_at IS NOT NULL AND btrim(COALESCE(due_on_override_reason, '')) <> ''));
  END IF;
END $$;

/* The review list and the review decision both ask "which sentences carry one",
 * and the answer is almost always none, so a partial index is a few pages rather
 * than a scan of every sentence the council holds. */
CREATE INDEX IF NOT EXISTS idx_sentence_due_override
  ON disposal.record_sentence (due_on_override) WHERE due_on_override IS NOT NULL;

-- --- 2. The assembler learns what a person cleared ---------------------------
/**
 * THE DATES OF ONE SENTENCE, PER LEG. 0220's function, with the cleared set.
 *
 * The three sources are unchanged and in the same order: a date somebody
 * entered, then the legacy single-date column for leg 1 of a single-trigger
 * class, then `disposal.auto_trigger_date`. What is new is the FIRST test: a leg
 * whose seq is in `p_cleared` answers NULL and does not fall through to the
 * other two. That is the whole of the fix for "clearing a date does nothing".
 *
 * `p_cleared` carries a default so the callers that legitimately have no
 * sentence row in hand (`sentenceFromMappingSql`, which is INSERTING one) keep
 * working unchanged. The old seven-argument function is dropped rather than left
 * beside this one: two functions that both answer "when does this record fall
 * due", one of which cannot see a records officer's correction, is the same
 * mistake 0220 refused to make with `disposal.due_on`.
 */
DROP FUNCTION IF EXISTS disposal.trigger_dates_for(uuid, date[], date, text, uuid, date, timestamptz);
CREATE OR REPLACE FUNCTION disposal.trigger_dates_for(
  p_class_id      uuid,
  p_stored        date[],
  p_legacy        date,
  p_blob_table    text,
  p_row_id        uuid,
  p_document_date date,
  p_registered_at timestamptz,
  p_cleared       int[] DEFAULT '{}'::int[]
) RETURNS date[]
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN n.mx IS NULL THEN NULL ELSE (
    SELECT array_agg(
             CASE WHEN g = ANY(COALESCE(p_cleared, '{}'::int[])) THEN NULL
             ELSE COALESCE(
               CASE WHEN p_stored IS NULL OR array_length(p_stored, 1) IS NULL
                         OR g > array_length(p_stored, 1) THEN NULL ELSE p_stored[g] END,
               CASE WHEN n.cnt = 1 AND g = 1 THEN p_legacy END,
               disposal.auto_trigger_date(t.trigger_field, t.user_date_name,
                                          p_blob_table, p_row_id, p_document_date, p_registered_at))
             END ORDER BY g)
      FROM generate_series(1, n.mx) AS g
      LEFT JOIN disposal.class_trigger t ON t.class_id = p_class_id AND t.seq = g)
  END
    FROM (SELECT max(seq) AS mx, count(*) AS cnt
            FROM disposal.class_trigger WHERE class_id = p_class_id) n
$$;

COMMENT ON FUNCTION disposal.trigger_dates_for(uuid, date[], date, text, uuid, date, timestamptz, int[]) IS
  'The one assembler of a sentence''s trigger dates: a date a person entered, then the legacy column for leg 1 of a single-trigger class, then an automatic source, except for a leg a person deliberately cleared, which stays NULL so the correction survives the next recompute.';

-- --- 3. The due date, with the decision in front of it -----------------------
/**
 * WHEN A SENTENCED RECORD FALLS DUE, given a review decision.
 *
 * The two-argument `disposal.sentence_due_on` is untouched and is still the
 * composition of `due_is_suppressed` and `due_on_multi`. This is that, with the
 * officer's recorded date preferred over it. One COALESCE, so there is still
 * exactly one piece of arithmetic in the product and this cannot drift from it.
 *
 * It exists for the callers holding ONE record (the preview a screen shows
 * before anything is written, and the single-record read). `disposal.recompute`
 * spells the same COALESCE out inline for the same measured reason 0220 gives:
 * PostgreSQL inlines `due_on_multi` into a query that calls it directly and
 * cannot inline it through a wrapper, and that is 1.3 seconds against 17 over a
 * council's register. db/disposaltest.js drives both and compares them.
 */
CREATE OR REPLACE FUNCTION disposal.sentence_due_on(
  p_class_id uuid, p_dates date[], p_override date
) RETURNS date
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(p_override, disposal.sentence_due_on(p_class_id, p_dates))
$$;

COMMENT ON FUNCTION disposal.sentence_due_on(uuid, date[], date) IS
  'disposal.sentence_due_on with a records officer''s recorded review decision in front of it. The decision wins where there is one; where there is not, this is the two-argument function exactly.';

-- --- 4. A review class that HAS a decision is an ordinary sentence -----------
/**
 * `disposal.sentence_state`, with one rule made conditional.
 *
 * Every rule 0216, 0217 and 0220 gave it survives. The single change is the
 * review branch: it used to hold a `requires_review` record at 'sentenced'
 * whatever else was true, which was correct while no due date could ever exist
 * for one. Now that a records officer can record the decision, a review class
 * with a due date has to behave like any other sentence, or the state on the
 * record would say "sentenced" while the due list, which reads `due_on` rather
 * than `state` (CATEGORY_CASE in disposal-run.sql.ts: "requires_review AND due_on
 * IS NULL"), said "due now". The two halves of this module disagreeing about
 * whether a record may be destroyed is the one thing it exists to prevent.
 *
 * Written as `AND p_due_on IS NULL` so the behaviour with NO decision is
 * identical to before: a review class with no recorded date still never falls
 * due, however old the record is.
 */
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
    -- A review class never falls due on its own; it appears on a review list
    -- until a records officer records the decision as a due date.
    WHEN COALESCE(p_requires_review, false) AND p_due_on IS NULL THEN 'sentenced'
    WHEN p_action = 'retain_in_agency'                     THEN 'sentenced'
    -- ANY undated leg. Normal, often for a decade, and not an error.
    WHEN COALESCE(array_length(p_undated, 1), 0) > 0       THEN 'awaiting_trigger'
    WHEN p_due_on IS NULL                                  THEN 'sentenced'
    -- NOTHING FALLS DUE UNDER AN AUTHORITY THAT IS NOT FULLY LOADED. Stated as
    -- "is not 'loaded'" (0217) so a fourth load state added later blocks by
    -- default instead of silently becoming disposable.
    WHEN p_load_state IS DISTINCT FROM 'loaded'            THEN 'sentenced'
    WHEN p_due_on <= CURRENT_DATE                          THEN 'due'
    ELSE 'sentenced'
  END
$$;

-- --- 5. Recompute reads both decisions ---------------------------------------
/**
 * 0220's recompute, with two inputs added and nothing else changed.
 *
 * It is restated in full rather than patched because a plpgsql body cannot be
 * amended in place, and because the candidate CTE is where both decisions have
 * to be read: a decision consulted anywhere else is a decision the recompute two
 * lines later would undo, which is the exact failure this migration exists for.
 *
 * The two additions:
 *   • `s.trigger_cleared_seqs` is handed to `disposal.trigger_dates_for`, so a
 *     cleared leg stays cleared instead of being re-derived from its automatic
 *     source.
 *   • `s.due_on_override` is COALESCEd in front of the fold, but only while
 *     `due_on_override_class_id` is still the class the sentence is on. A
 *     resentence, a mapping change or an outcome rule that moves the record
 *     therefore cancels the decision without knowing anything about it.
 *
 * The movable arm gains nothing: a record whose review decision has just been
 * recorded is written with its due date in the same transaction as the decision,
 * and from then on it is an ordinary "due_on has passed" row, which the first
 * arm already covers.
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
                                      s.trigger_cleared_seqs) AS new_dates,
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
  'Recomputes a sentence''s trigger dates, due date and state over the class''s whole trigger set, honouring the two decisions only a person can make: a leg they cleared stays cleared, and a review decision they recorded is the due date. The only writer of due_on.';

-- --- 6. What recording a date WOULD do, without writing anything -------------
/**
 * THE CONSEQUENCE, BEFORE THE CLICK.
 *
 * Recording a trigger date is the act that can make a record destroyable, so the
 * screen has to be able to say what date it will fall due on BEFORE the officer
 * commits to it. That answer may not be computed in TypeScript. There is one
 * piece of due-date arithmetic in this product and a second one written in
 * another language for a preview is how the preview and the save come to
 * disagree on the screen where somebody is about to make records destroyable.
 *
 * So the preview runs the SAME assembly the save will: it takes the sentence's
 * stored dates, applies the one leg being changed (a NULL date meaning "cleared",
 * with the cleared set adjusted exactly as the service adjusts it), hands the
 * result to `disposal.trigger_dates_for` and then to `disposal.sentence_due_on`.
 * Writes nothing.
 *
 * Returns NULL where the record has no sentence, which the caller reports as the
 * refusal it is.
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
           rs.trigger_cleared_seqs,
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
           -- …and the cleared set as it would be afterwards: recording a date
           -- takes the leg off it, clearing one puts it on.
           CASE WHEN p_date IS NULL
                THEN (SELECT array_agg(DISTINCT x) FROM unnest(s.trigger_cleared_seqs || ARRAY[p_seq]) x)
                ELSE (SELECT COALESCE(array_agg(x), '{}'::int[])
                        FROM unnest(s.trigger_cleared_seqs) x WHERE x <> p_seq) END AS cleared
      FROM s
  ), folded AS (
    SELECT p.*,
           disposal.trigger_dates_for(p.class_id, p.stored,
                                      CASE WHEN p_seq = 1 THEN p_date ELSE p.trigger_date END,
                                      p_blob_table, p_row_id, p.document_date, p.registered_at,
                                      p.cleared) AS dates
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

-- --- 7. The officer whose job this is has to be able to do it ----------------
/*
 * `POST /api/disposal/trigger-date/...` was `admin.config`, which db/seed/
 * 0097_disposal_roles.sql explicitly says the disposal roles do NOT get: "a
 * records officer should not need the keys to the machine to do their job". It
 * is now `disposal.edit`, which is the module's own write permission, and which
 * the Records Manager role did not hold either, because until now nothing under
 * `@PermModule('disposal')` was gated on it.
 *
 * Granting it changes nothing else: every other write on that controller carries
 * its own explicit permission (disposal.hold, disposal.propose,
 * disposal.authorise, disposal.execute), so `disposal.edit` gates exactly the
 * two routes added for recording a date and recording a review decision.
 *
 * Written as a UNION, the way the seed writes it, so it is idempotent and cannot
 * remove a permission an administrator granted by hand. The seed itself is not
 * edited: a council that installed before today would never re-run it.
 */
UPDATE platform.app_role
   SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['disposal.edit']))
 WHERE code = 'records_manager'
   AND NOT (permissions @> ARRAY['disposal.edit']);

-- --- 8. Make what is stored agree with what is now computed ------------------
-- On a fresh install and on an upgrade alike this should touch NOTHING: both new
-- facts default to "nobody decided anything", so every due date and every state
-- comes out exactly as it did before. It runs anyway, because "should touch
-- nothing" and "touches nothing" are only the same sentence if something checks.
SELECT disposal.recompute();
