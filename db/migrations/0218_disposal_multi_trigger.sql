-- =============================================================================
-- 0218_disposal_multi_trigger.sql
--
-- A CLASS CAN HAVE MORE THAN ONE TRIGGER, AND THE LONGEST ONE WINS.
--
-- 0215 gave `disposal.class` a single `trigger_code` and a single
-- `retention_years`. That was wrong, and it was wrong in the most dangerous
-- direction available. The real authorities — FA450, GA28, GA37, GA40, FA367,
-- FA402, FA404, FA428, GDA8, GDA17, as issued and exported — contain 1,048
-- disposal classes, and **36 of them carry two or three triggers at once**:
--
--     FA450-05.03  Provision of direct care and/or services
--         Destroyed  25 years after Date of Birth
--         Destroyed   7 years after Termination Date
--
--     GDA17-01.01.01  Group A Hospitals
--         Destroyed  15 years after last attendance
--         Destroyed  25 years after Date of Birth
--
-- The authority's own words for this are "whichever is the LONGER", and every
-- one of the 1,491 exported rows carries `Use Earliest Disposal Date = False`,
-- which says the same thing in the export's own terms.
--
-- Collapsing those to one trigger is not a loss of fidelity, it is an early
-- destruction. `FA450-05.03` reduced to its 7-year leg would destroy a record
-- about a child up to eighteen years before it may lawfully be destroyed — and
-- the 36 affected classes are precisely the ones where that matters most:
-- children, patients, people in care. So the model changes rather than the data
-- being flattened to fit it.
--
-- THE RULE, STATED ONCE
-- -----------------------------------------------------------------------------
--   due_on = MAX over every trigger of (that trigger's date + its period)
--
-- and MIN instead of MAX only where the authority says `use_earliest`. A trigger
-- whose date is not yet known contributes NOTHING to a MAX — which is exactly
-- right, because "we do not yet know when this becomes due" must never resolve
-- to "it is due now". Hence: while ANY trigger is undated, the class is not due.
--
-- WHAT ELSE THE REAL DATA CARRIED THAT THE MODEL DID NOT
-- -----------------------------------------------------------------------------
--   • MONTHS. Six classes are 1, 3 or 6 months, not whole years. `retention_years`
--     silently truncated them to zero — a destruction due immediately.
--   • A GENUINE ZERO period (FA367-01.06: destroy at the Disposal Date itself),
--     which is a real instruction and must be distinguishable from "no period
--     recorded", which is not.
--   • The trigger VOCABULARY IS THE AUTHORITY'S, NOT OURS. 20 user-defined date
--     names (Completed Date, Expiry Date, Last Reference Date, Disposal Date,
--     Date of Birth, Termination Date, Incident Date …) and 11 system fields.
--     Seed 0096 invented twelve triggers from first principles; the vocabulary
--     now comes from the authorities, because a records officer must recognise
--     it as the one they already sentence against.
--
-- The old single-trigger columns on `disposal.class` are KEPT, not dropped: an
-- authority a council loaded under 0215/0216 must not become unreadable. They
-- are now a derived summary of the trigger rows — the ONE trigger where there is
-- one, and NULL where there are several, so nothing can read a two-trigger class
-- as if it had one period. `disposal.class_trigger` is the authority.
--
-- Additive and idempotent.
-- =============================================================================

-- --- 1. The triggers on a class ---------------------------------------------
CREATE TABLE IF NOT EXISTS disposal.class_trigger (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id      uuid NOT NULL REFERENCES disposal.class(id) ON DELETE CASCADE,
  /** Ordinal within the class, so a re-load is an upsert rather than a pile-up. */
  seq           int NOT NULL,

  /** 'destroy' or 'state_archive' — the export's Destroyed / Archived. A class
   *  whose triggers disagree about the action is refused by the loader: "destroy
   *  it or keep it for ever" is not something to average. */
  action        text NOT NULL,

  /** The period. Years AND months, both explicit, both defaulting to zero rather
   *  than NULL — because zero is a real instruction here (destroy AT the trigger
   *  date) and NULL is the absence of one, and the two must never be confused. */
  years         int NOT NULL DEFAULT 0,
  months        int NOT NULL DEFAULT 0,

  /** The record date the period runs from, in the authority's own terms:
   *  'UserDefined' plus `user_date_name`, or a system field such as
   *  DateInactive / DateSuperseded / DateLastAction / DateClosed. Kept verbatim
   *  so a class can be read back against the published authority without
   *  translation, which is what makes an audit possible. */
  trigger_field text NOT NULL,
  user_date_name text,

  /** Reserved: every exported row says NoRounding, but the format carries it and
   *  an authority that rounds to end-of-year would otherwise silently not. */
  rounding      text NOT NULL DEFAULT 'NoRounding',

  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT class_trigger_action_chk CHECK (action IN ('destroy','state_archive')),
  CONSTRAINT class_trigger_period_chk CHECK (years >= 0 AND months >= 0),
  -- 'UserDefined' without a name is a trigger that names no date at all.
  CONSTRAINT class_trigger_user_named_chk CHECK (
    trigger_field <> 'UserDefined' OR (user_date_name IS NOT NULL AND user_date_name <> ''))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_class_trigger_seq ON disposal.class_trigger (class_id, seq);
CREATE INDEX IF NOT EXISTS idx_class_trigger_class ON disposal.class_trigger (class_id);

-- --- 2. What the class itself now carries ------------------------------------
ALTER TABLE disposal.class
  /** False = the latest of the triggers governs ("whichever is the longer"),
   *  which is the case in every one of the 1,491 rows exported from the ten
   *  authorities. True exists because the format carries it and an authority
   *  that means the earliest must not be read as meaning the longest. */
  ADD COLUMN IF NOT EXISTS use_earliest boolean NOT NULL DEFAULT false,
  /** A heading — a function or an activity — rather than a disposal class. 443
   *  of the 1,491 exported rows are these. They carry no trigger and nothing may
   *  ever be sentenced to one; they exist so the hierarchy a records officer
   *  navigates is the authority's own. */
  ADD COLUMN IF NOT EXISTS is_heading boolean NOT NULL DEFAULT false,
  /** The parent in the authority's own numbering, e.g. FA450-01.00 for
   *  FA450-01.01. Text rather than a foreign key because a load arrives in file
   *  order and a parent may follow its child. */
  ADD COLUMN IF NOT EXISTS parent_class_no text,
  /** When the entry itself came into force, and when it ceased. From the
   *  export's "Active date range". */
  ADD COLUMN IF NOT EXISTS active_from date,
  ADD COLUMN IF NOT EXISTS active_to date,
  /** The authority's own row identity, so a re-export can be reconciled against
   *  what was loaded rather than matched on a title that may have been edited. */
  ADD COLUMN IF NOT EXISTS source_identifier text;

CREATE INDEX IF NOT EXISTS idx_class_parent ON disposal.class (authority_id, parent_class_no);

-- A heading is not a disposal class and must never be sentenced to.
-- `sentence_class_chk` on record_sentence stops an unsentenced state without a
-- class; this stops the other end.
ALTER TABLE disposal.class DROP CONSTRAINT IF EXISTS class_heading_not_actionable_chk;
ALTER TABLE disposal.class ADD CONSTRAINT class_heading_not_actionable_chk
  CHECK (NOT is_heading OR disposal_action = 'retain_in_agency');

-- --- 3. The due date, over the trigger set ----------------------------------
/**
 * ONE PLACE, AS BEFORE — but now it folds a set rather than reading a column.
 *
 * `p_dates` is the trigger dates in `seq` order, aligned with the class's
 * triggers. A NULL means that trigger's date is not yet known.
 *
 * THE NULL RULE IS THE WHOLE SAFETY ARGUMENT. If any trigger is undated, the
 * answer is NULL — not "the ones we do know". A MAX that skipped unknowns would
 * make FA450-05.03 due seven years after termination while the date of birth
 * leg, the longer one, was simply not yet recorded. Unknown must propagate.
 */
CREATE OR REPLACE FUNCTION disposal.due_on_multi(
  p_class_id uuid,
  p_dates    date[],
  p_earliest boolean
) RETURNS date
LANGUAGE sql STABLE AS $$
  SELECT CASE
    -- No triggers at all: nothing computes a due date. Not an error — a heading,
    -- or a class the authority expresses only in prose.
    WHEN NOT EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = p_class_id) THEN NULL
    -- Any unknown trigger date poisons the answer, deliberately. See above.
    WHEN EXISTS (
      SELECT 1 FROM disposal.class_trigger t
       WHERE t.class_id = p_class_id
         AND (p_dates IS NULL
              OR array_length(p_dates, 1) IS NULL
              OR t.seq > array_length(p_dates, 1)
              OR p_dates[t.seq] IS NULL)) THEN NULL
    ELSE (
      SELECT CASE WHEN COALESCE(p_earliest, false)
                  THEN MIN(p_dates[t.seq] + make_interval(years => t.years, months => t.months))
                  ELSE MAX(p_dates[t.seq] + make_interval(years => t.years, months => t.months))
             END::date
        FROM disposal.class_trigger t
       WHERE t.class_id = p_class_id)
  END
$$;

/** How many triggers a class has — what a screen needs to say "2 triggers,
 *  whichever is the longer" instead of showing one and hiding the other. */
CREATE OR REPLACE FUNCTION disposal.trigger_count(p_class_id uuid) RETURNS int
LANGUAGE sql STABLE AS $$
  SELECT count(*)::int FROM disposal.class_trigger WHERE class_id = p_class_id
$$;

-- --- 4. Keep the legacy summary columns honest -------------------------------
/**
 * `disposal.class.retention_years` and `trigger_code` predate this migration and
 * are still read by code written against 0215/0216. They become a SUMMARY:
 * populated where a class has exactly one trigger, and NULL where it has
 * several.
 *
 * NULL rather than "the first one" is the point. Anything still reading the old
 * columns gets no answer for a multi-trigger class, and no answer forces the
 * caller into `due_on_multi`. Had this filled in the first trigger instead, the
 * old code would have carried on producing a confident, short, wrong date for
 * exactly the 36 classes this migration exists for.
 */
CREATE OR REPLACE FUNCTION disposal.sync_class_summary(p_class_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM disposal.class_trigger WHERE class_id = p_class_id;
  IF n = 1 THEN
    UPDATE disposal.class c
       SET retention_years = t.years + (t.months / 12),
           trigger_code = COALESCE(NULLIF(t.user_date_name, ''), t.trigger_field),
           updated_at = now()
      FROM disposal.class_trigger t
     WHERE t.class_id = c.id AND c.id = p_class_id;
  ELSIF n > 1 THEN
    UPDATE disposal.class
       SET retention_years = NULL, trigger_code = 'multiple', updated_at = now()
     WHERE id = p_class_id;
  END IF;
END
$$;

COMMENT ON TABLE disposal.class_trigger IS
  'The triggers on a disposal class — a class may have several, and the LONGEST governs ("whichever is the longer"; use_earliest inverts it). 36 of the 1,048 classes in the ten NSW authorities have more than one, and they are the child, patient and care-recipient classes where collapsing them to one would destroy a record years early.';
COMMENT ON FUNCTION disposal.due_on_multi(uuid, date[], boolean) IS
  'The single opinion about when a sentenced record falls due. Returns NULL if ANY trigger date is unknown: an unknown must never resolve to "due now".';
