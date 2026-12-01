-- =============================================================================
-- 0217_sentence_state_partial_authority.sql
--
-- ONE WORD, AND WHY IT NEEDED ITS OWN MIGRATION.
--
-- `disposal.sentence_state` (0216) decided whether a sentenced record was `due`
-- by testing:
--
--     WHEN p_load_state = 'not_loaded' THEN 'sentenced'
--
-- The authority's load state has THREE values, not two: 'not_loaded', 'partial'
-- and 'loaded'. A partially-loaded authority is one whose class list failed
-- validation half way through, and the loader's own words for that state are
-- that disposal stays blocked under it — a class list that is half a legal
-- instrument is not a legal instrument.
--
-- So the test above let 'partial' through. The consequence was not a wrong
-- destruction, because both of the places that can actually act re-check the
-- load state at query time and refuse — the run half tests `<> 'loaded'`, and
-- after the integration pass so does the authorities half. It was worse in a
-- quieter way: the STORED state on those records still said `due`, so the
-- register's own due count included records nothing would ever act on. A count
-- of things due for destruction that cannot be destroyed is the kind of number
-- that gets believed, and then reported.
--
-- The rule this restores is the one the module is built on: there is ONE
-- opinion about whether a record is due, and everything else reads it.
--
-- WHY NOT JUST EDIT 0216. Migrations are forward-only and tracked by filename in
-- `public.schema_migrations` — an edit to an applied file never re-runs, so the
-- councils and test databases that already have 0216 would keep the old
-- function for ever while a fresh install got the new one. That divergence is
-- far more dangerous than an extra file. CREATE OR REPLACE is the correct tool
-- and this is what it is for.
--
-- Idempotent, and safe to apply to a database that never had the bug.
-- =============================================================================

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
    -- Decisions survive: these are states somebody put a record into, and they
    -- must not be recomputed away by the calendar.
    WHEN p_current IN ('on_hold', 'approved', 'disposed', 'transferred') THEN p_current
    WHEN p_class_id IS NULL                                THEN 'unsentenced'
    WHEN p_action = 'retain_permanently'                   THEN 'retained_permanently'
    -- A review class never falls due on its own; it appears on a review list.
    WHEN COALESCE(p_requires_review, false)                THEN 'sentenced'
    WHEN p_action = 'retain_in_agency'                     THEN 'sentenced'
    -- Normal, and often for a decade. Not an error.
    WHEN p_trigger_date IS NULL                            THEN 'awaiting_trigger'
    WHEN p_due_on IS NULL                                  THEN 'sentenced'
    -- THE FIX. Anything that is not fully loaded blocks, including 'partial'.
    -- Stated as "not loaded" rather than as a list of the blocking values, so a
    -- fourth load state added later blocks by default instead of silently
    -- becoming disposable.
    WHEN p_load_state IS DISTINCT FROM 'loaded'            THEN 'sentenced'
    WHEN p_due_on <= CURRENT_DATE                          THEN 'due'
    ELSE 'sentenced'
  END
$$;

-- Correct the rows already carrying the wrong stored state. Bounded: it can only
-- ever move a record OUT of 'due', never into it.
UPDATE disposal.record_sentence s
   SET state = 'sentenced', updated_at = now()
  FROM disposal.class c
  JOIN disposal.authority a ON a.id = c.authority_id
 WHERE s.class_id = c.id
   AND s.state = 'due'
   AND a.class_load_state IS DISTINCT FROM 'loaded';

COMMENT ON FUNCTION disposal.sentence_state(text, uuid, date, date, text, boolean, text) IS
  'The single opinion about whether a sentenced record is due. Anything other than a fully loaded authority blocks — a half-loaded class list is not a legal instrument, and a due count nothing can act on gets believed and then reported.';
