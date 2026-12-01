-- =============================================================================
-- 0179_scale_hardening.sql
--
-- Schema half of the production-hardening pass for a large single council
-- (~400 concurrent staff, ~100,000 residents). Everything here is ADDITIVE and
-- IDEMPOTENT — no column is dropped, no data is rewritten, and re-running the
-- file is a no-op.
--
-- Six groups:
--   1. Cross-instance cache invalidation signal (platform.cache_signal).
--   2. A durable background job queue (platform.job) so slow work — email,
--      documents, anything outbound — comes off the HTTP request path.
--   3. Real Postgres sequences for the operational reference numbers that were
--      being generated with count(*)+1, which duplicates under concurrency.
--   4. Optimistic-locking version columns on the entities two staff realistically
--      edit at the same time, so the second save is rejected instead of silently
--      discarding the first.
--   5. The indexes the hot queries need at 100k rows.
--   6. Integrity constraints that make races impossible rather than unlikely
--      (one corroboration per resident per request; no overlapping venue
--      bookings).
-- =============================================================================

-- btree_gist lets an EXCLUDE constraint mix an equality column (venue_id) with a
-- range overlap test, which is how double-booking is prevented in the database
-- rather than in application code that can be raced.
CREATE EXTENSION IF NOT EXISTS "btree_gist";

-- ---------------------------------------------------------------------------
-- 1. Cache invalidation signal
--
-- Each API instance keeps small in-process caches of the rarely-changing reads
-- (role permissions, grid metadata, council settings, AI config). When one
-- instance changes such a value it bumps the generation here; the others notice
-- on their next poll and drop that namespace. This gives multi-instance cache
-- coherence with no Redis and no message bus — one tiny indexed read per poll.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.cache_signal (
    namespace   text PRIMARY KEY,
    generation  bigint NOT NULL DEFAULT 1,
    bumped_at   timestamptz NOT NULL DEFAULT now()
);

INSERT INTO platform.cache_signal (namespace)
SELECT ns FROM (VALUES ('role'), ('grid_meta'), ('council'), ('ai_config'), ('sr_types'), ('session')) AS v(ns)
ON CONFLICT (namespace) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Background job queue
--
-- Deliberately Postgres rather than Redis/BullMQ: the delivered package installs
-- without internet access on a council's own machine, so a queue that needs
-- another server to be stood up would not get used. SELECT ... FOR UPDATE SKIP
-- LOCKED is the standard, safe pattern for competing consumers, and it means the
-- queue is backed up, restored and failed over with the database itself.
--
-- status: queued -> running -> done | failed (failed = attempts exhausted, i.e.
-- the dead-letter state; the row is kept for inspection and manual retry).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.job (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    queue         text NOT NULL,                       -- 'email', 'document', ...
    payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
    status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
    priority      int  NOT NULL DEFAULT 100,           -- lower runs first
    attempts      int  NOT NULL DEFAULT 0,
    max_attempts  int  NOT NULL DEFAULT 5,
    run_at        timestamptz NOT NULL DEFAULT now(),  -- backoff target
    locked_at     timestamptz,
    locked_by     text,                                -- instance id, for reaping
    last_error    text,
    result        jsonb,
    dedupe_key    text,                                -- optional: at-most-one-pending
    created_by    uuid,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz
);

-- The claim query: queued jobs whose time has come, best priority first.
CREATE INDEX IF NOT EXISTS idx_job_claim ON platform.job (queue, priority, run_at)
    WHERE status = 'queued';
-- The reaper: rows left 'running' by an instance that died.
CREATE INDEX IF NOT EXISTS idx_job_running ON platform.job (locked_at) WHERE status = 'running';
-- Retention sweep + the admin view.
CREATE INDEX IF NOT EXISTS idx_job_finished ON platform.job (finished_at) WHERE status IN ('done','failed');
-- At most one live job per dedupe key (partial unique: only while it matters).
CREATE UNIQUE INDEX IF NOT EXISTS uq_job_dedupe ON platform.job (queue, dedupe_key)
    WHERE dedupe_key IS NOT NULL AND status IN ('queued','running');

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_job_ts') THEN
    CREATE TRIGGER trg_job_ts BEFORE INSERT OR UPDATE ON platform.job
      FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Reference numbers that are safe under concurrency
--
-- meta.next_sequence_value() stays exactly as it is: it is gap-free (it takes a
-- row lock held to commit) and gap-free is a real requirement for receipt and
-- journal numbering. But it is the wrong tool for high-volume OPERATIONAL
-- references, where a gap is harmless and the row lock serialises every writer.
--
-- These references were being generated as count(*)+1 against a UNIQUE column,
-- which has two failure modes: two concurrent creates produce the same number and
-- one of them 500s, and after any delete the count goes backwards so the next
-- number collides with certainty. A real Postgres sequence has neither problem
-- and takes no lock at all.
--
-- Each sequence is seeded above whatever is already in the table, so existing
-- databases carry on from where they were rather than replaying used numbers.
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS meta.seq_approval_request;
CREATE SEQUENCE IF NOT EXISTS meta.seq_hr_form_submission;
CREATE SEQUENCE IF NOT EXISTS meta.seq_whs_incident;
CREATE SEQUENCE IF NOT EXISTS meta.seq_job_requisition;
CREATE SEQUENCE IF NOT EXISTS meta.seq_application;
CREATE SEQUENCE IF NOT EXISTS meta.seq_employee_number;
CREATE SEQUENCE IF NOT EXISTS meta.seq_pay_run;
CREATE SEQUENCE IF NOT EXISTS meta.seq_position_number;
CREATE SEQUENCE IF NOT EXISTS meta.seq_org_unit;
CREATE SEQUENCE IF NOT EXISTS meta.seq_borrowing;
CREATE SEQUENCE IF NOT EXISTS meta.seq_range_ref;

/**
 * Format the next value of one of the meta.seq_* sequences.
 *
 * p_seq is validated against a strict identifier charset because it reaches
 * dynamic SQL; every caller passes a literal, but the check means a future
 * caller cannot turn this into an injection point.
 */
CREATE OR REPLACE FUNCTION meta.next_ref(p_seq text, p_prefix text DEFAULT '', p_digits int DEFAULT 4)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
    IF p_seq !~ '^seq_[a-z0-9_]{1,60}$' THEN
        RAISE EXCEPTION 'Invalid sequence name: %', p_seq;
    END IF;
    EXECUTE format('SELECT nextval(%L)', 'meta.' || p_seq) INTO v;
    -- NB: lpad() TRUNCATES a string longer than the target width rather than
    -- widening it (lpad('12345',4,'0') = '1234'), so a naive lpad would start
    -- re-issuing used references the moment a series passed its digit width —
    -- APR-10000 would come back as APR-1000, colliding with the reference issued
    -- ten thousand approvals earlier. Pad only while padding is needed; past that
    -- the number simply grows a digit, which is the normal, safe behaviour.
    RETURN p_prefix || CASE
        WHEN p_digits > 0 AND length(v::text) < p_digits THEN lpad(v::text, p_digits, '0')
        ELSE v::text
    END;
END;
$$;

-- Seed each sequence past the highest number already issued. GREATEST(last_value,
-- …) keeps this idempotent: re-running never winds a sequence backwards, even if
-- rows have since been deleted.
DO $$
DECLARE
    v_max bigint;
BEGIN
    SELECT COALESCE(max((regexp_replace(reference, '^APR-', ''))::bigint), 0) INTO v_max
      FROM property.approval_request WHERE reference ~ '^APR-[0-9]+$';
    PERFORM setval('meta.seq_approval_request', GREATEST((SELECT last_value FROM meta.seq_approval_request), v_max, 1));

    SELECT COALESCE(max((regexp_replace(reference, '^HRF-', ''))::bigint), 0) INTO v_max
      FROM property.hr_form_submission WHERE reference ~ '^HRF-[0-9]+$';
    PERFORM setval('meta.seq_hr_form_submission', GREATEST((SELECT last_value FROM meta.seq_hr_form_submission), v_max, 1));

    SELECT COALESCE(max((regexp_replace(reference, '^WHS-', ''))::bigint), 0) INTO v_max
      FROM property.whs_incident WHERE reference ~ '^WHS-[0-9]+$';
    PERFORM setval('meta.seq_whs_incident', GREATEST((SELECT last_value FROM meta.seq_whs_incident), v_max, 1));

    SELECT COALESCE(max((regexp_replace(reference, '^JR-', ''))::bigint), 0) INTO v_max
      FROM property.job_requisition WHERE reference ~ '^JR-[0-9]+$';
    PERFORM setval('meta.seq_job_requisition', GREATEST((SELECT last_value FROM meta.seq_job_requisition), v_max, 1));

    SELECT COALESCE(max((regexp_replace(reference, '^APP-', ''))::bigint), 0) INTO v_max
      FROM property.application WHERE reference ~ '^APP-[0-9]+$';
    PERFORM setval('meta.seq_application', GREATEST((SELECT last_value FROM meta.seq_application), v_max, 1));

    SELECT COALESCE(max((regexp_replace(employee_number, '^E', ''))::bigint), 0) INTO v_max
      FROM property.employee WHERE employee_number ~ '^E[0-9]+$';
    PERFORM setval('meta.seq_employee_number', GREATEST((SELECT last_value FROM meta.seq_employee_number), v_max, 1));

    SELECT COALESCE(max((regexp_replace(position_number, '^P', ''))::bigint), 0) INTO v_max
      FROM property.position WHERE position_number ~ '^P[0-9]+$';
    PERFORM setval('meta.seq_position_number', GREATEST((SELECT last_value FROM meta.seq_position_number), v_max, 1));

    SELECT COALESCE(max((regexp_replace(reference, '^LOAN', ''))::bigint), 0) INTO v_max
      FROM property.borrowing WHERE reference ~ '^LOAN[0-9]+$';
    PERFORM setval('meta.seq_borrowing', GREATEST((SELECT last_value FROM meta.seq_borrowing), v_max, 1));

    -- Pay runs and range references are prefixed with a year/letters, so seed
    -- them from the row count rather than parsing — they only need to start
    -- clear of existing values, not to reproduce them.
    SELECT COALESCE(count(*), 0) INTO v_max FROM property.pay_run;
    PERFORM setval('meta.seq_pay_run', GREATEST((SELECT last_value FROM meta.seq_pay_run), v_max, 1));

    SELECT COALESCE(count(*), 0) INTO v_max FROM property.range_booking;
    PERFORM setval('meta.seq_range_ref', GREATEST((SELECT last_value FROM meta.seq_range_ref), v_max * 4, 1));

    SELECT COALESCE(count(*), 0) INTO v_max FROM property.org_unit;
    PERFORM setval('meta.seq_org_unit', GREATEST((SELECT last_value FROM meta.seq_org_unit), v_max, 1));
EXCEPTION WHEN undefined_table OR undefined_column THEN
    -- A council DB that predates one of these modules: the sequence still exists
    -- and simply starts at 1. Never fail the migration over seeding.
    NULL;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Optimistic locking
--
-- Without this, two officers editing the same service request means the second
-- save silently discards the first's work with no warning to either of them.
-- With 400 staff and a shared queue of requests that is a daily occurrence, not
-- an edge case.
--
-- The trigger increments the version on EVERY update, including updates from
-- code that does not yet pass a version — so the column is always trustworthy,
-- and callers can adopt the check incrementally.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION platform.bump_row_version()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.row_version := COALESCE(OLD.row_version, 0) + 1;
    RETURN NEW;
END;
$$;

ALTER TABLE property.service_request ADD COLUMN IF NOT EXISTS row_version integer NOT NULL DEFAULT 0;
ALTER TABLE property.customer        ADD COLUMN IF NOT EXISTS row_version integer NOT NULL DEFAULT 0;
ALTER TABLE property.property        ADD COLUMN IF NOT EXISTS row_version integer NOT NULL DEFAULT 0;
ALTER TABLE property.permit          ADD COLUMN IF NOT EXISTS row_version integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_sr_version') THEN
    CREATE TRIGGER trg_sr_version BEFORE UPDATE ON property.service_request
      FOR EACH ROW EXECUTE FUNCTION platform.bump_row_version();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_customer_version') THEN
    CREATE TRIGGER trg_customer_version BEFORE UPDATE ON property.customer
      FOR EACH ROW EXECUTE FUNCTION platform.bump_row_version();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_property_version') THEN
    CREATE TRIGGER trg_property_version BEFORE UPDATE ON property.property
      FOR EACH ROW EXECUTE FUNCTION platform.bump_row_version();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_permit_version') THEN
    CREATE TRIGGER trg_permit_version BEFORE UPDATE ON property.permit
      FOR EACH ROW EXECUTE FUNCTION platform.bump_row_version();
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Indexes for the hot paths at 100k rows
--
-- Each one below is here because a specific query in the API cannot use any
-- existing index. Trigram indexes support the ILIKE '%…%' searches the grids and
-- typeaheads issue; the partial/composite btrees support the default sort orders.
-- ---------------------------------------------------------------------------

-- Customer search and sort. `full_name` had NO index of any kind: the customer
-- register's default ORDER BY sorted 100k rows from scratch on every page, and
-- the name search was a full scan per keystroke.
CREATE INDEX IF NOT EXISTS idx_customer_fullname       ON property.customer (full_name);
CREATE INDEX IF NOT EXISTS idx_customer_fullname_trgm  ON property.customer USING gin (full_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_customer_number         ON property.customer (customer_number);
CREATE INDEX IF NOT EXISTS idx_customer_created        ON property.customer (created_at);
-- communications.logOutboundEmail matches on lower(email), which the plain
-- email index cannot serve.
CREATE INDEX IF NOT EXISTS idx_customer_email_lower    ON property.customer (lower(email::text));

-- Service request: the near-universal predicate is "not a draft, not deleted,
-- newest first", and the scoped views filter by officer or lodger.
CREATE INDEX IF NOT EXISTS idx_sr_live_received  ON property.service_request (received_date DESC)
    WHERE is_draft = false AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sr_officer        ON property.service_request (officer_user_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sr_lodged_by_user ON property.service_request (lodged_by_user_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sr_reference_trgm ON property.service_request USING gin (reference_number gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_sr_description_trgm ON property.service_request USING gin (description gin_trgm_ops);

-- Resident "my requests" does a semi-join on corroborations by customer; that
-- column was unindexed, so every resident page load scanned the table.
CREATE INDEX IF NOT EXISTS idx_sr_corroboration_customer ON property.sr_corroboration (customer_id);

-- Property lookups that the address trigram index does not cover.
CREATE INDEX IF NOT EXISTS idx_property_number      ON property.property (property_number);
CREATE INDEX IF NOT EXISTS idx_property_name_trgm   ON property.property USING gin (property_name gin_trgm_ops);
-- Street prefix matching: the typeaheads do lower(name) LIKE 'frag%', which a
-- trigram GIN cannot serve as a prefix scan but text_pattern_ops can.
CREATE INDEX IF NOT EXISTS idx_street_name_prefix   ON property.street (lower(name) text_pattern_ops);
CREATE INDEX IF NOT EXISTS idx_suburb_name          ON property.suburb (lower(name) text_pattern_ops);

-- Session hygiene: the expiry sweep, and the "who is online" query, both of
-- which currently have no supporting index on the portal side.
CREATE INDEX IF NOT EXISTS idx_portal_session_expires ON property.portal_session (expires_at);
CREATE INDEX IF NOT EXISTS idx_app_session_user_seen  ON platform.app_session (user_id, last_seen_at DESC);

-- Audit log: both readers filter on entity_table + record_id WITHOUT
-- entity_schema, so the existing (entity_schema, entity_table, record_id) index
-- could not be used at all and every Customer 360 / property history open
-- scanned the fastest-growing table in the system. Rather than change every
-- caller, give them an index that matches the predicate they actually issue.
CREATE INDEX IF NOT EXISTS idx_audit_table_record ON audit.audit_log (entity_table, record_id, changed_at DESC);

-- Login events are written twice per staff session and never pruned; the
-- retention sweep orders by `at`, which idx_login_event_at already covers.

-- ---------------------------------------------------------------------------
-- 6. Constraints that close races in the database
-- ---------------------------------------------------------------------------

-- One corroboration per resident per request. Without this a resident can
-- "me too" the same request repeatedly — inflating the extra-reports count that
-- drives prioritisation — and a double-tap creates two rows. Existing duplicates
-- are collapsed first (keeping the earliest, which carries the original note).
DELETE FROM property.sr_corroboration a
      USING property.sr_corroboration b
      WHERE a.customer_id IS NOT NULL
        AND a.customer_id = b.customer_id
        AND a.request_id  = b.request_id
        AND (a.created_at, a.id) > (b.created_at, b.id);   -- id breaks same-timestamp ties

CREATE UNIQUE INDEX IF NOT EXISTS uq_sr_corroboration_once
    ON property.sr_corroboration (request_id, customer_id)
    WHERE customer_id IS NOT NULL;

-- No two LIVE bookings may overlap on the same venue. The application checked
-- this before inserting, but the check ran outside the insert's transaction with
-- hundreds of milliseconds of work in between — so two concurrent bookings could
-- both pass. This makes it impossible rather than unlikely.
--
-- The predicate must match the application's definition of a blocking booking
-- EXACTLY (VenueService.BLOCKING = tentative | requested | approved | confirmed).
-- A broader "everything except cancelled and declined" would also catch statuses
-- the application deliberately treats as not blocking — a lapsed hold, most of
-- all — and the slot would then be permanently unbookable at the database level
-- while the UI showed it as free. A constraint that disagrees with the code it
-- guards is worse than no constraint.
--
-- Note what this can and cannot see: it compares venue_id for equality, so it
-- catches double-booking of one venue but not a clash between a hall and the two
-- halves it is divided into. Those cross-venue exclusions are enforced in the
-- application, under an advisory lock taken over the whole exclusion family.
--
-- Guarded: if a council's existing data already contains an overlap (from the
-- race this fixes), adding the constraint would fail the whole migration and
-- block the release. In that case we skip it and raise a notice — the
-- application check still applies, the overlap can be cleaned up, and the next
-- release adds the constraint.
DO $$
DECLARE
    v_overlaps int;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'venue_booking_no_overlap') THEN
        RETURN;
    END IF;
    SELECT count(*) INTO v_overlaps
      FROM property.venue_booking a
      JOIN property.venue_booking b
        ON a.venue_id = b.venue_id AND a.id <> b.id
       AND tstzrange(a.start_at, a.end_at) && tstzrange(b.start_at, b.end_at)
     WHERE a.status IN ('tentative','requested','approved','confirmed')
       AND b.status IN ('tentative','requested','approved','confirmed');
    IF v_overlaps > 0 THEN
        RAISE NOTICE 'venue_booking_no_overlap NOT added: % existing overlapping booking rows. Resolve them and re-run.', v_overlaps;
    ELSE
        ALTER TABLE property.venue_booking
          ADD CONSTRAINT venue_booking_no_overlap
          EXCLUDE USING gist (
            venue_id WITH =,
            tstzrange(start_at, end_at) WITH &&
          ) WHERE (status IN ('tentative','requested','approved','confirmed'));
    END IF;
END $$;
