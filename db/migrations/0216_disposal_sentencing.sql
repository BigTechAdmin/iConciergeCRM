-- =============================================================================
-- 0216_disposal_sentencing.sql
--
-- THE ARITHMETIC OF A SENTENCE, IN ONE PLACE — and the link that turns 0214's
-- free-text `disposal_class` into a reference to a real class of a real
-- authority.
--
-- WHY THIS IS A MIGRATION AND NOT CODE
-- -----------------------------------------------------------------------------
-- 0215 stores `due_on` rather than deriving it, for the reason its own header
-- gives: three of the states a record can be in are DECISIONS somebody made
-- ('on_hold', 'approved', 'disposed') and cannot be recomputed from dates at
-- all, so mixing computed and decided in one column would be worse than storing
-- the lot and keeping it true.
--
-- Storing it creates the failure this file exists to prevent. A STALE `due_on`
-- is how a record becomes destroyable a year early: the class's retention is
-- corrected from 7 years to 12, and the four hundred sentences already carrying
-- the old answer keep it. There is no error, no warning and nothing on a screen
-- — the register simply says a record is due when it is not, and a disposal run
-- is a list of things a register said were due.
--
-- The defence is that there is EXACTLY ONE PLACE the number is computed, and
-- that both the per-record path (TypeScript, one row at a time) and the bulk
-- path (a set-based INSERT over half a million rows) go through it. A function
-- in the database is the only place both of those can reach without one of them
-- carrying a second copy of the formula — and a second copy of a retention
-- formula is precisely the thing that ends up one year short.
--
-- So: `disposal.due_on()` is the formula, `disposal.sentence_state()` is the
-- state machine, `disposal.auto_trigger_date()` is the (short, honest) list of
-- trigger dates the registers can supply by themselves, and
-- `disposal.recompute()` is the single UPDATE that puts all three back into
-- disposal.record_sentence. Nothing else may compute a due date.
--
-- Additive and idempotent. No existing column changes and no default changes.
-- =============================================================================

-- --- 1. The class map points at a real class --------------------------------
/**
 * 0214's `platform.record_class_map.disposal_class` is free text, and on the
 * classification screen it reads "Not set" for every mapping because LGERP ships
 * no authority references (seed 0095 explains why at length). Free text was the
 * right shape while there was nothing behind it. There is now.
 *
 * BOTH COLUMNS ARE KEPT, and that is not indecision:
 *
 *   `disposal_class_id`  is what SENTENCES a record. It resolves to a retention
 *                        period, a trigger and a disposal action, and it is the
 *                        only thing a due date may be computed from.
 *
 *   `disposal_class`     stays as the human-readable reference that travels OUT
 *                        of LGERP — onto platform.record_metadata, into the
 *                        EDRMS export, and into the disposal register, all of
 *                        which are read by systems and people who have never
 *                        heard of our uuid. It is maintained from the class when
 *                        one is chosen, so the two cannot disagree.
 *
 * ON DELETE SET NULL rather than CASCADE or RESTRICT: deleting a class the
 * council loaded by mistake must not delete the classification MAPPING (which is
 * the council's own configuration, and carries the record class, the marking and
 * the container pattern), and must not be refused outright either. What it
 * should do is put the mapping back to "no disposal class", which is a visible,
 * blocking, recoverable state — the screen counts them.
 */
ALTER TABLE platform.record_class_map
  ADD COLUMN IF NOT EXISTS disposal_class_id uuid REFERENCES disposal.class(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_record_class_map_disposal
    ON platform.record_class_map (disposal_class_id)
    WHERE disposal_class_id IS NOT NULL;

COMMENT ON COLUMN platform.record_class_map.disposal_class_id IS
  'The real disposal class a document filed under this mapping is sentenced to. `disposal_class` beside it stays the human-readable reference that leaves LGERP; this is the one a due date may be computed from.';

-- --- 2. THE formula ---------------------------------------------------------
/**
 * WHEN A RECORD FALLS DUE. The only implementation of it in the product.
 *
 * NULL means "no date can be computed", and NULL is the safe answer: a sentence
 * with no due date never appears on a disposal run. Every branch below returns
 * NULL for a reason worth stating, because each one is a case where a number
 * would have been invented:
 *
 *   no trigger date        The triggering event has not happened. A development
 *                          file sentenced today may not be triggered for a
 *                          decade. This is the NORMAL long-lived state, not an
 *                          error, and it is why `idx_sentence_awaiting` exists.
 *
 *   requires_review        The class says no date can fall due on its own — a
 *                          person must decide. Computing one anyway is the whole
 *                          failure `requires_review` was added to prevent.
 *
 *   retain_permanently /   The record is never destroyed. A due date on it would
 *   retain_in_agency       put it on a destruction list.
 *
 *   no retention period    A class with no number of years cannot produce one.
 *                          The loader refuses a `destroy` class in this state
 *                          (and so does the CHECK in 0215), so reaching here
 *                          means an authority that transfers or archives without
 *                          naming a period, which is real and must not be guessed
 *                          at.
 *
 * `transfer` and `required_as_state_archive` DO fall due when they carry a
 * period: "transfer to State Archives 25 years after the file is closed" is a
 * date, and a records officer needs it on a work list. What happens on that date
 * is the disposal action's business, not this function's.
 */
CREATE OR REPLACE FUNCTION disposal.due_on(
  p_trigger_date    date,
  p_retention_years int,
  p_requires_review boolean,
  p_action          text
) RETURNS date
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_trigger_date IS NULL                                     THEN NULL
    WHEN COALESCE(p_requires_review, false)                          THEN NULL
    WHEN p_action IN ('retain_permanently', 'retain_in_agency')      THEN NULL
    WHEN p_retention_years IS NULL                                   THEN NULL
    ELSE (p_trigger_date + make_interval(years => p_retention_years))::date
  END
$$;

COMMENT ON FUNCTION disposal.due_on(date, int, boolean, text) IS
  'The ONE place a disposal due date is computed. NULL means no date can be computed and is the safe answer — a sentence with no due date never appears on a disposal run.';

-- --- 3. The state machine ---------------------------------------------------
/**
 * WHAT STATE A SENTENCE IS IN, given its dates and its class.
 *
 * Two rules make this safe to run over the whole register at any time:
 *
 *  1. A DECIDED STATE IS NEVER RECOMPUTED. 'on_hold', 'approved', 'disposed' and
 *     'transferred' are things a person did. A hold placed for a GIPA
 *     application must not be lifted because a date passed, and a record that
 *     has been destroyed does not become 'due' again. They are returned
 *     unchanged, whatever the dates now say.
 *
 *  2. NOTHING FALLS DUE UNDER AN AUTHORITY WHOSE CLASSES WERE NEVER LOADED.
 *     `class_load_state = 'not_loaded'` is the shipped state and it BLOCKS
 *     disposal — that is the promise 0215 makes, and this is where it is kept
 *     for the sentencing half. A record under such an authority stays
 *     'sentenced': visible, counted, and never on a due list.
 */
CREATE OR REPLACE FUNCTION disposal.sentence_state(
  p_current         text,
  p_class_id        uuid,
  p_trigger_date    date,
  p_due_on          date,
  p_action          text,
  p_requires_review boolean,
  p_load_state      text
) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
    -- Decisions survive. See rule 1 above.
    WHEN p_current IN ('on_hold', 'approved', 'disposed', 'transferred') THEN p_current
    WHEN p_class_id IS NULL                                THEN 'unsentenced'
    WHEN p_action = 'retain_permanently'                   THEN 'retained_permanently'
    -- A review class never falls due on its own; it appears on a review list.
    WHEN COALESCE(p_requires_review, false)                THEN 'sentenced'
    WHEN p_action = 'retain_in_agency'                     THEN 'sentenced'
    -- Normal, and often for a decade. Not an error.
    WHEN p_trigger_date IS NULL                            THEN 'awaiting_trigger'
    WHEN p_due_on IS NULL                                  THEN 'sentenced'
    WHEN p_load_state = 'not_loaded'                       THEN 'sentenced'
    WHEN p_due_on <= CURRENT_DATE                          THEN 'due'
    ELSE 'sentenced'
  END
$$;

-- --- 4. The trigger dates a register can supply by itself --------------------
/**
 * THE AUTOMATIC TRIGGER SOURCES, and there are only three, deliberately.
 *
 * `disposal.trigger_kind.auto_source` names the register event that can supply a
 * trigger date without asking anybody. Seed 0096 fills that column in for
 * exactly the triggers this function actually implements and leaves every other
 * one NULL, because an `auto_source` naming a source nothing reads is worse than
 * an empty column: a records officer would believe those dates were arriving.
 *
 *   created            platform.record_metadata.document_date — the date ON the
 *                      document, which the capture and the cutover manifest both
 *                      supply. Falls back to the registration date, because a
 *                      record with no document date still has one of those.
 *
 *   registered         platform.record_metadata.registered_at — when the council
 *                      took the record onto its register. Always present.
 *
 *   action_completed   property.service_request.finalised_date, reached through
 *                      property.sr_attachment.request_id. This is the one that
 *                      earns the mechanism: "destroy 7 years after action
 *                      completed" is the single most common sentence in local
 *                      government, and a council's service requests already
 *                      record the day the action was completed. Nobody should
 *                      have to key that in half a million times.
 *
 * Everything else — the file closed, the property sold, the asset disposed of,
 * employment ended, the person reaching 25 — is a fact about the WORLD that no
 * table in this product records as an event. Those dates arrive from a person or
 * from a migration, and until they do the record sits in 'awaiting_trigger'.
 *
 * Returns NULL when nothing is known, which leaves the sentence exactly where it
 * was. It never overwrites a trigger date that is already set — the caller
 * decides that, and `disposal.recompute` uses COALESCE so a date somebody
 * entered by hand always wins over one this function found.
 */
CREATE OR REPLACE FUNCTION disposal.auto_trigger_date(
  p_trigger_code  text,
  p_blob_table    text,
  p_row_id        uuid,
  p_document_date date,
  p_registered_at timestamptz
) RETURNS date
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v date;
BEGIN
  IF p_trigger_code = 'created' THEN
    RETURN COALESCE(p_document_date, p_registered_at::date);
  ELSIF p_trigger_code = 'registered' THEN
    RETURN p_registered_at::date;
  ELSIF p_trigger_code = 'action_completed' AND p_blob_table = 'property.sr_attachment' THEN
    SELECT sr.finalised_date::date INTO v
      FROM property.sr_attachment a
      JOIN property.service_request sr ON sr.id = a.request_id
     WHERE a.id = p_row_id;
    RETURN v;
  END IF;
  RETURN NULL;
END
$$;

-- --- 5. The single UPDATE that keeps it all true ----------------------------
/**
 * RECOMPUTE `trigger_date`, `due_on` and `state` for the sentences named.
 *
 * Called after every event that can change the answer, and there are exactly
 * four of them:
 *
 *   • a record is sentenced, or its class is changed;
 *   • a trigger date arrives (entered, migrated, or found by
 *     `auto_trigger_date` because the service request was finalised);
 *   • a class's RETENTION IS CORRECTED — the case that motivates the whole file;
 *   • the calendar moves, so that a 'sentenced' record becomes 'due'. That one
 *     is nobody's action at all, which is why it runs on the maintenance tick.
 *
 * Scoped by class, or by one record, or (with all parameters NULL) over
 * everything. The WHERE clause only touches rows whose computed values have
 * actually changed, so running it over a whole register repeatedly is cheap and
 * writes nothing when nothing has moved.
 *
 * Rows in a DECIDED state are updated only in the sense that
 * `disposal.sentence_state` hands their state straight back — their `due_on` is
 * still refreshed, because a held record whose class retention was corrected
 * must show the corrected date the moment the hold is released.
 *
 * `p_only_movable` IS FOR THE FOURTH CASE, AND IT IS NOT AN OPTIMISATION
 * -----------------------------------------------------------------------------
 * The first three are events: something happened, and the rows it could have
 * affected are named. "The calendar moved" names nothing, so the tick that
 * handles it would have to consider EVERY sentence — a full scan of a table
 * holding four hundred thousand rows, joining three others and calling a
 * per-row plpgsql function, once a minute, for ever. On a council's single
 * server that is not a background task; it is the load.
 *
 * With `p_only_movable` the tick considers only the rows the calendar can
 * actually move, and both arms are index-supported:
 *
 *   • 'sentenced' with a due date that has now passed → 'due'
 *     (idx_sentence_due, the partial index on due_on)
 *   • waiting on a trigger whose date can be found automatically — a service
 *     request finalised since the last pass
 *     (idx_sentence_awaiting, the partial index on trigger_code)
 *
 * Nothing else changes without an event, so nothing else needs looking at. It is
 * the same statement with a narrower candidate set, deliberately, rather than a
 * second copy of the formula that could drift from this one.
 *
 * Measured on 300,000 sentences, 40 of them genuinely due: the narrowed pass
 * takes 8 ms, the whole-register pass 5.3 seconds. Once a minute, that is the
 * difference between a background task and a server that is permanently busy
 * recomputing dates that have not moved.
 */
DROP FUNCTION IF EXISTS disposal.recompute(uuid, text, text, uuid);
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
  WITH candidate AS (
    SELECT s.blob_table, s.blob_column, s.row_id,
           s.state       AS old_state,
           s.trigger_date AS old_trigger,
           s.due_on      AS old_due,
           -- A date somebody entered always beats one we can find for ourselves.
           COALESCE(s.trigger_date,
                    disposal.auto_trigger_date(COALESCE(s.trigger_code, c.trigger_code),
                                               s.blob_table, s.row_id,
                                               m.document_date, m.registered_at)) AS new_trigger,
           c.retention_years, c.requires_review, c.disposal_action,
           s.class_id, a.class_load_state
      FROM disposal.record_sentence s
      LEFT JOIN disposal.class      c ON c.id = s.class_id
      LEFT JOIN disposal.authority  a ON a.id = c.authority_id
      LEFT JOIN platform.record_metadata m
             ON m.blob_table = s.blob_table AND m.blob_column = s.blob_column AND m.row_id = s.row_id
     WHERE (p_class_id    IS NULL OR s.class_id    = p_class_id)
       AND (p_blob_table  IS NULL OR s.blob_table  = p_blob_table)
       AND (p_blob_column IS NULL OR s.blob_column = p_blob_column)
       AND (p_row_id      IS NULL OR s.row_id      = p_row_id)
       -- See the header. Only the rows the calendar can move, both arms served
       -- by a partial index from 0215.
       AND (NOT p_only_movable
            OR (s.state = 'sentenced' AND s.due_on IS NOT NULL AND s.due_on <= CURRENT_DATE)
            OR (s.trigger_date IS NULL
                AND s.state IN ('unsentenced', 'awaiting_trigger', 'sentenced')
                AND COALESCE(s.trigger_code, c.trigger_code) IN (
                      SELECT k.code FROM disposal.trigger_kind k WHERE k.auto_source IS NOT NULL)))
  ), computed AS (
    SELECT k.*,
           disposal.due_on(k.new_trigger, k.retention_years, k.requires_review, k.disposal_action) AS new_due
      FROM candidate k
  ), final AS (
    SELECT y.*,
           disposal.sentence_state(y.old_state, y.class_id, y.new_trigger, y.new_due,
                                   y.disposal_action, y.requires_review, y.class_load_state) AS new_state
      FROM computed y
  )
  UPDATE disposal.record_sentence s
     SET trigger_date = f.new_trigger,
         due_on       = f.new_due,
         state        = f.new_state,
         updated_at   = now()
    FROM final f
   WHERE s.blob_table  = f.blob_table
     AND s.blob_column = f.blob_column
     AND s.row_id      = f.row_id
     AND (s.trigger_date IS DISTINCT FROM f.new_trigger
       OR s.due_on       IS DISTINCT FROM f.new_due
       OR s.state        IS DISTINCT FROM f.new_state);

  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

COMMENT ON FUNCTION disposal.recompute(uuid, text, text, uuid, boolean) IS
  'Recomputes trigger_date, due_on and state for the sentences named. The only writer of due_on. Call it after a sentence changes, after a trigger date arrives, after a class retention is corrected, and — with p_only_movable — on the maintenance tick, so the calendar moving is not somebody''s job to notice and is not a full scan every minute either.';
