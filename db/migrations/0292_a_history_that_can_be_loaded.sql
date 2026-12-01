-- =============================================================================
-- 0292_a_history_that_can_be_loaded.sql
--
-- THE SERVICE REQUEST HISTORY WAS THE LARGEST DATASET WITH NO WAY IN.
--
-- A council cutting over to this product has, in its old CRM, somewhere between
-- forty thousand and a quarter of a million closed and open service requests. It
-- is the single biggest register they hold, and it is the one their residents ask
-- about: "I reported that tree last winter". There was no loader for it, so the
-- only honest answer a council could give was that the history stayed in the old
-- system, which means keeping the old system, which means the cutover never
-- finishes.
--
-- The loader itself is apps/api/src/migration/loaders.ts. Two things in the
-- SCHEMA had to change first, and both of them are the kind of fault that would
-- not have been found until long after go-live.
--
-- ======================== 1. THE SEARCH WOULD HAVE BEEN BLANK ================
--
-- property.service_request.search_text is a derived column (migration 0265): one
-- column carrying the reference, the description, the location, the customer's
-- name, the type's name and the property address, with a trigram index over it,
-- because searching those five things across four tables with OR could not use
-- an index and was the slowest thing in the product.
--
-- It is maintained by a BEFORE trigger, and that trigger was an ORIGIN trigger.
-- The bulk loader runs with `session_replication_role = replica`, which is how a
-- hundred thousand rows load in seconds instead of twenty minutes — and which
-- turns ORIGIN triggers off. So every migrated request would have been written
-- with search_text NULL, and a council's entire history would have been
-- invisible to the one search their staff use all day. The register would have
-- listed them. The search box would have found none of them. Nobody would have
-- connected the two.
--
-- Migration 0198 wrote the rule for exactly this: a trigger that maintains a
-- DERIVED COLUMN — a value the rest of the system reads and no loader supplies —
-- is marked ENABLE ALWAYS, so it fires under replica role too. 0265 came after
-- 0198 and was never added to that list. This adds it, along with the service
-- request timestamp trigger, on the same reasoning.
--
-- ======================== 2. A NOTE HAD NO IDENTITY ==========================
--
-- property.sr_comment is the officer notes and the resident correspondence on a
-- request, and it has no unique constraint of any kind — correctly, because two
-- officers can leave the same note on the same day and both are real.
--
-- That is fine for a screen and wrong for a load. Re-running a corrected notes
-- file is the normal thing to do during a cutover rehearsal, and with no identity
-- every re-run would have added a second copy of every note. A council doing
-- three rehearsals would reach go-live with four copies of two hundred thousand
-- notes and no way to tell which was which.
--
-- So a migrated note carries the key it was loaded under, and that key is unique.
-- It is nullable and it is only ever written by the loader: a note typed by an
-- officer has no legacy key and is unaffected, which is why this is a partial
-- unique index rather than a constraint on the column.
-- =============================================================================

-- =============================================================================
-- 1. THE DERIVED-COLUMN TRIGGERS THE FAST PATH MUST NOT SKIP
-- =============================================================================
/* Same shape as the list in migration 0198 section 8, and for the same reason.
   Guarded on the trigger existing, so an install that has not reached 0265 (or a
   future one that renames it) does not fail the migration — and so this can be
   re-run. */
DO $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('property.service_request', 'trg_sr_search_text'),     -- composes search_text (0265)
      /* created_at / updated_at. It keeps a created_at the loader supplies
         (COALESCE(NEW.created_at, now())) rather than overwriting it, so it is
         safe under a bulk load and the row still gets an updated_at. */
      ('property.service_request', 'trg_service_request_ts')
    ) AS t(tbl, trg)
  LOOP
    IF EXISTS (SELECT 1 FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
                WHERE c.oid = r.tbl::regclass AND g.tgname = r.trg AND NOT g.tgisinternal) THEN
      EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER %I', r.tbl, r.trg);
      n := n + 1;
    END IF;
  END LOOP;
  RAISE NOTICE 'Service request derived-column triggers: % promoted to ENABLE ALWAYS.', n;
END $$;

/* AND THE ROWS THAT WERE ALREADY LOADED WITHOUT ONE.
   A demonstration install, or anything loaded by a bulk path before this
   migration, has search_text NULL and is therefore unfindable. The column is
   recomputed from the row, which is cheap and idempotent. */
UPDATE property.service_request sr
   SET search_text = property.sr_search_text(sr)
 WHERE sr.search_text IS NULL;

-- =============================================================================
-- 2. A MIGRATED NOTE CARRIES THE KEY IT WAS LOADED UNDER
-- =============================================================================
ALTER TABLE property.sr_comment
  ADD COLUMN IF NOT EXISTS legacy_key text;

COMMENT ON COLUMN property.sr_comment.legacy_key IS
  'The key a migrated note was loaded under: the request reference, the date, and a digest of the text. '
  'Nullable and written only by the migration loader — a note an officer types has none. It exists because '
  'sr_comment has no unique constraint (two officers CAN leave the same note on the same day, and both are '
  'real), which is right for a screen and wrong for a load: without it, every re-run of a corrected notes '
  'file during a cutover rehearsal would add a second copy of every note. Migration 0292.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_sr_comment_legacy_key
  ON property.sr_comment (legacy_key) WHERE legacy_key IS NOT NULL;

-- =============================================================================
-- 3. WHERE A MIGRATED REQUEST CAME FROM
-- =============================================================================
/* A request loaded from an old system is not a request lodged here, and the
   difference matters on the screen an officer opens three years later. Without
   it the record looks as though this council created it, in this product, on the
   day the cutover ran — so a 2019 complaint appears to have been raised in 2026
   by whoever ran the load.

   `lodged_by` already distinguishes customer from staff and is about WHO, not
   WHERE, so it is not the place for this. One nullable column, set by the
   loader, naming the system the record came out of. */
ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS migrated_from text;

COMMENT ON COLUMN property.service_request.migrated_from IS
  'The system this request was loaded out of, where it was loaded rather than lodged here. Null for '
  'everything raised in LGERP. It is what stops a 2019 complaint reading as though it was raised on the '
  'day the cutover ran, and it is what a records officer needs in order to answer "is this our record or '
  'theirs". Migration 0292.';

CREATE INDEX IF NOT EXISTS idx_sr_migrated_from
  ON property.service_request (migrated_from) WHERE migrated_from IS NOT NULL;
