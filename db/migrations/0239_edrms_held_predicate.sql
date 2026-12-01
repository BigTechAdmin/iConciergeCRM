-- =============================================================================
-- 0239_edrms_held_predicate.sql
--
-- "HELD" IN ONE PLACE.
--
-- 0238 section 7 gave its own reason for existing: "the definition of 'stale' and
-- 'waiting' in ONE place — the work list and the dashboard tile disagreeing about
-- how many documents are stuck is how a council stops believing either of them."
-- `held` was the one count that did not get it. The summary view counts a held
-- document as a `pending` row carrying a `status_detail` — rule 3's document,
-- waiting on the council to say what their EDRMS calls a security marking — and
-- `GET /api/edrms/drop/queue` could filter on `status` alone, so the Held tile
-- opened a work list of every waiting document and then apologised for the
-- difference in a sentence under it.
--
-- A tile of 12 over a list of 480, with an apology, is worse than no tile: the
-- number that is supposed to be the work list is the one thing on the screen a
-- records officer cannot act on.
--
-- So the predicate becomes a function, the view is redefined to call it, and the
-- queue filters on the same call. There is now one answer to "is this document
-- held", and a change to it changes the tile and the list together or neither.
--
-- Additive and idempotent. No column, no table, no data.
-- =============================================================================

/**
 * RULE 3, AS ONE EXPRESSION.
 *
 * Both halves matter and neither is sufficient. `pending` alone is every document
 * waiting to be written, most of which are simply waiting their turn. A
 * `status_detail` alone would catch a `skipped` row, which carries the records
 * officer's own reason for taking it off the queue — a decision somebody made,
 * not a document stuck behind a mapping nobody has done.
 *
 * IMMUTABLE because it is a pure function of its two arguments, which is what
 * lets it be used in a FILTER on a view and in a WHERE without the planner having
 * to assume it might read the database.
 */
CREATE OR REPLACE FUNCTION platform.edrms_capture_is_held(p_status text, p_status_detail text)
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT p_status = 'pending' AND p_status_detail IS NOT NULL $$;

COMMENT ON FUNCTION platform.edrms_capture_is_held(text, text) IS
  'Is this capture HELD — queued, and waiting on the council to say what their EDRMS calls its security marking (0238 rule 3)? The one definition: platform.edrms_capture_summary.held counts through it and the queue filters through it, so the tile and the work list behind it cannot disagree.';

-- The same view as 0238, with its `held` count now going through the function.
-- Every other column is unchanged and is repeated verbatim, because CREATE OR
-- REPLACE VIEW replaces the whole definition and an omitted column here would be
-- a column silently removed from every screen that reads it.
CREATE OR REPLACE VIEW platform.edrms_capture_summary AS
SELECT
  count(*) FILTER (WHERE c.status = 'pending')::int  AS pending,
  count(*) FILTER (WHERE c.status = 'written')::int  AS written,
  count(*) FILTER (WHERE c.status = 'captured')::int AS captured,
  count(*) FILTER (WHERE c.status = 'failed')::int   AS failed,
  count(*) FILTER (WHERE c.status = 'rejected')::int AS rejected,
  count(*) FILTER (WHERE c.status = 'skipped')::int  AS skipped,
  count(*) FILTER (
    WHERE c.status = 'written'
      AND c.written_at < now() - make_interval(days => (SELECT stale_after_days FROM platform.edrms_drop_config WHERE id = 1))
  )::int AS stale,
  -- Held by rule 3: described, queued, and waiting on the council to say what
  -- their EDRMS calls this marking. The predicate is the function above and is
  -- not written out again here.
  count(*) FILTER (WHERE platform.edrms_capture_is_held(c.status, c.status_detail))::int AS held,
  max(c.written_at)  AS last_written_at,
  max(c.returned_at) AS last_returned_at
FROM platform.edrms_capture c;
