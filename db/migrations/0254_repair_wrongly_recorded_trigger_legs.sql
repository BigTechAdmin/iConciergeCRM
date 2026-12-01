-- =============================================================================
-- 0254_repair_wrongly_recorded_trigger_legs.sql
--
-- THE DATABASES 0253 ALREADY RAN ON, WHERE IT MARKED THE VERY LEGS IT EXISTED
-- TO FREE.
--
-- Migration 0253 added `trigger_recorded_seqs` and backfilled it for the records
-- a council already held, deciding by comparison who had put each stored trigger
-- date there. Its part 6 marked a leg as RECORDED when the stored date differed
-- from what the automatic source supplies:
--
--     FILTER (WHERE COALESCE(stored, legacy) IS NOT NULL
--               AND COALESCE(stored, legacy) IS DISTINCT FROM derived)
--
-- and `IS DISTINCT FROM` is true against NULL. So on the one population 0253 was
-- written for, a service request finalised and then REOPENED, where the source
-- now supplies nothing at all, the stale due date was not freed. It was relabelled
-- as a records officer's recorded decision, which is the one label a recompute
-- may never overturn, and it then stood for ever. Reproduced on the shipped seed:
-- a request finalised 2015-06-30 on a seven-year class, later reopened, came out
-- of the upgrade as state `due`, due_on 2022-06-30, trigger_recorded_seqs {1},
-- and was offered to a disposal run, on the strength of a completion that had
-- been reversed.
--
-- 0253 is corrected in place (it now insists on `derived IS NOT NULL` before it
-- believes a difference means anything), and that is enough for a council who
-- has not installed it yet. It is no use at all to one who has: migrations are
-- forward-only and tracked by filename, so a file that has run never runs again,
-- and the wrong marks stay exactly where they are. This file is the other half
-- of that correction, for those databases, and it is a no-op everywhere else.
--
-- WHICH MARKS ARE THE BACKFILL'S, AND WHICH ARE A PERSON'S
-- -----------------------------------------------------------------------------
-- `trigger_recorded_seqs` did not exist before 0253, so EVERY mark present the
-- moment 0253 committed was written by that backfill, and every mark added since
-- came from the service layer (SentencingService.setTriggerDate, a caller
-- sentencing with a date in hand, an outcome rule copying a determination date).
-- The question is therefore only "was this mark there at 0253's commit, or put
-- there afterwards", and `record_sentence.updated_at` answers it: every one of
-- those writers stamps `updated_at = now()` in the same statement that changes
-- the array, and 0253's backfill did not stamp it at all.
--
-- So a sentence whose `updated_at` has not moved past the moment 0253 was applied
-- cannot have had its list changed since, and its marks are the backfill's.
--
-- A sentence that HAS been written since is the case that has to be decided
-- rather than known, because plenty of ordinary things write one (a hold, a
-- disposal run, a recompute that moved a state) and none of those touches the
-- list. The rule taken here is to leave the marks alone only where the write
-- looks like a DATING: `sentence_source = 'manual'`, which is what both paths
-- that record a trigger date set, or an outcome rule's own sentence. Every other
-- sentence is repaired, because leaving a wrong mark in place is the direction
-- that ends in a destruction and removing a right one only asks an officer to
-- enter a date again.
--
-- AND THE REPAIR CAN ONLY EVER MOVE A RECORD TOWARDS "NOT DUE". It does one
-- thing: it takes a leg OFF the recorded list, and only where the automatic
-- source supplies nothing today. `disposal.trigger_dates_for` then derives that
-- leg afresh, gets nothing, and one undated leg keeps the whole record off every
-- disposal run. Nothing here can date a leg, shorten a retention or make a
-- record destroyable, whichever way its judgement falls.
--
-- WHERE THE BOUNDARY COMES FROM. `public.schema_migrations.applied_at` for
-- 0253, which the runner writes as each file commits. A database that somehow
-- has no such row falls back to `now()`, which makes the guard match nothing and
-- repairs every candidate leg: the same safe direction, stated rather than left
-- to chance.
--
-- IDEMPOTENT. The repair is expressed as a whole-array recomputation guarded by
-- `IS DISTINCT FROM`, so running it twice changes nothing the second time, and
-- after the first run the legs it freed have no stored date left to argue about.
-- It is kept as a FUNCTION rather than a loose statement so it can be re-run on a
-- restored copy and so db/disposaltest.js can build the damaged state and prove
-- the repair on it, which a statement that lives only inside a migration nobody
-- can run twice cannot be.
-- =============================================================================

CREATE OR REPLACE FUNCTION disposal.repair_derived_recorded_legs(
  p_since timestamptz DEFAULT NULL
) RETURNS int
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  v_since timestamptz;
  n int;
BEGIN
  -- The moment migration 0253 was applied. Marks older than it are the
  -- backfill's, because nothing else could have written one.
  v_since := COALESCE(
    p_since,
    (SELECT max(applied_at) FROM public.schema_migrations
      WHERE filename = 'migrate:0253_derived_trigger_dates_are_not_recorded_ones.sql'),
    now());

  WITH candidate AS (
    SELECT s.blob_table, s.blob_column, s.row_id, s.class_id, s.trigger_recorded_seqs,
           m.document_date, m.registered_at
      FROM disposal.record_sentence s
      LEFT JOIN platform.record_metadata m
             ON m.blob_table = s.blob_table AND m.blob_column = s.blob_column AND m.row_id = s.row_id
     WHERE array_length(s.trigger_recorded_seqs, 1) IS NOT NULL
       -- A dating done since the upgrade is left alone. See the header: this is
       -- the one case that is decided rather than known, and it is decided in
       -- favour of the person who typed the date.
       AND NOT (s.updated_at > v_since
                AND (s.sentence_source = 'manual' OR s.outcome_rule_id IS NOT NULL))
  ), kept AS (
    -- The list as it should have been: a leg stays marked where the product
    -- cannot date it for this record (nothing but a person could have put a date
    -- there, exactly as 0253 part 2 has it), or where its automatic source is
    -- still answering, so the mark is a real judgement about a real difference.
    -- A leg whose source is silent comes off, which is the whole repair.
    SELECT c.blob_table, c.blob_column, c.row_id,
           COALESCE(array_agg(g ORDER BY g) FILTER (
                      WHERE NOT disposal.trigger_auto_applies(t.trigger_field, t.user_date_name, c.blob_table)
                         OR disposal.auto_trigger_date(t.trigger_field, t.user_date_name,
                                                       c.blob_table, c.row_id,
                                                       c.document_date, c.registered_at) IS NOT NULL),
                    '{}'::int[]) AS seqs
      FROM candidate c
      CROSS JOIN LATERAL unnest(c.trigger_recorded_seqs) AS g
      -- LEFT, so a marker left behind for a leg the class no longer has is kept
      -- rather than quietly dropped. It dates nothing and costs nothing.
      LEFT JOIN disposal.class_trigger t ON t.class_id = c.class_id AND t.seq = g
     GROUP BY c.blob_table, c.blob_column, c.row_id
  )
  UPDATE disposal.record_sentence s
     SET trigger_recorded_seqs = k.seqs
    FROM kept k
   WHERE s.blob_table = k.blob_table AND s.blob_column = k.blob_column AND s.row_id = k.row_id
     AND s.trigger_recorded_seqs IS DISTINCT FROM k.seqs;

  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

COMMENT ON FUNCTION disposal.repair_derived_recorded_legs(timestamptz) IS
  'Migration 0254''s repair, kept re-runnable. Takes off disposal.record_sentence.trigger_recorded_seqs every leg whose automatic source supplies nothing today, which is the population migration 0253''s backfill wrongly marked as a records officer''s recorded date (IS DISTINCT FROM is true against NULL). A leg dated since 0253 was applied through the manual or outcome paths is left alone. It can only ever REMOVE a mark, so a record can only move towards awaiting_trigger, never towards being due. Idempotent.';

-- --- The repair, and then the one writer of due_on ---------------------------
-- On a database installed after 0253 was corrected this finds nothing to do. On
-- one the defective backfill ran against, this is where the reopened requests
-- lose the due dates they should never have kept.
SELECT disposal.repair_derived_recorded_legs();
SELECT disposal.recompute();
