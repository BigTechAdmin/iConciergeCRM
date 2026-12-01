-- =============================================================================
-- 0198_migration_ledger.sql
--
-- THE MIGRATION LEDGER — turning imports.import_batch / imports.import_row from
-- a title-import staging area into the one place every council data load is
-- recorded, so that a cutover can be previewed, resumed, re-run, inspected long
-- after the request that started it, and — when it should not have happened —
-- reverted.
--
-- Four things this file adds, and why each one is load-bearing:
--
--  1. THE BATCH KNOWS WHAT IT WAS.  target_entity, column_mapping, options and
--     mode turn a batch from "some rows arrived" into a reproducible statement
--     of intent: this file, mapped these columns, with these value mappings and
--     this date format, into this register, as a dry run or for real. A dry run
--     and the commit that follows it are the same code over the same ledger —
--     which is the only way a preview can honestly promise what a commit will do.
--
--  2. THE ROWS KEEP THEIR RAW TEXT AND THEIR VERDICT.  import_row already stored
--     the raw row, a status and an error. It now also stores the NATURAL KEY the
--     loader derived, the record the row produced, and whether it inserted,
--     updated or was skipped. That is what makes a re-run safe: a row whose
--     natural key already exists is matched, not duplicated.
--
--  3. THE BATCH KNOWS WHAT IT CREATED (imports.import_artifact).  Per-row status
--     is not enough to undo a load: one row can create a property, a parcel, an
--     owner role and an assessment. The artifact table records every record a
--     batch wrote, in the order it wrote them, with the prior values for an
--     update. Revert walks it backwards. Foreign keys do the rest: if something
--     outside the batch now points at a record, the DELETE raises and the whole
--     revert rolls back, which is exactly the "fail safely" we want — a rate
--     assessment attached to a migrated property MUST stop that property being
--     deleted rather than cascade over it.
--
--  4. THE UPLOAD IS CHUNKED (imports.import_chunk).  A 100,000-row CSV is 30–60
--     MB. The browser posts it in slices which are appended here, then the batch
--     is queued and a background worker drains it. Nothing holds an HTTP request
--     open for the duration of a load, so a closed tab cannot stop one.
--
-- Also here:
--   * LEGACY REFERENCE COLUMNS on the four registers whose rows have no natural
--     key of their own (customers, debtors, creditors, assets are identified by
--     NAME, which is not unique and not stable). A council's own identifier goes
--     in legacy_ref, with a unique partial index, so the second run of the same
--     file finds the row it created on the first.
--   * meta.advance_sequence_past(), the mechanism for "push the sequence past
--     the highest imported value" — without it the first record created after a
--     cutover collides with one the council brought across.
--   * ENABLE ALWAYS on the triggers that maintain DERIVED COLUMNS, so the bulk
--     loader's `session_replication_role = replica` skips audit and convenience
--     triggers WITHOUT silently skipping the ones that keep a register correct.
--     See the block at the bottom — it is the most consequential twenty lines in
--     this file.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. The batch: what was loaded, how, and how far it got
-- ---------------------------------------------------------------------------
ALTER TABLE imports.import_batch
    ADD COLUMN IF NOT EXISTS target_entity   citext,
    ADD COLUMN IF NOT EXISTS mode            text NOT NULL DEFAULT 'commit',
    ADD COLUMN IF NOT EXISTS column_mapping  jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS options         jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS stage           text NOT NULL DEFAULT 'received',
    ADD COLUMN IF NOT EXISTS rows_seen       integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS applied_count   integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS inserted_count  integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS updated_count   integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS skipped_count   integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS bytes_received  bigint  NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS upload_complete boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS started_at      timestamptz,
    ADD COLUMN IF NOT EXISTS heartbeat_at    timestamptz,
    ADD COLUMN IF NOT EXISTS error_message   text,
    ADD COLUMN IF NOT EXISTS summary         jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS reverted_at     timestamptz,
    ADD COLUMN IF NOT EXISTS reverted_by     uuid REFERENCES platform.app_user(id);

ALTER TABLE imports.import_batch ALTER COLUMN jurisdiction SET DEFAULT 'NSW';

-- `kind` was fixed to the two title feeds; a council data load is a third kind.
ALTER TABLE imports.import_batch DROP CONSTRAINT IF EXISTS import_batch_kind_check;
ALTER TABLE imports.import_batch ADD CONSTRAINT import_batch_kind_check
    CHECK (kind IN ('title_particular','property_transfer','dataset'));

-- The state machine gains the states a queued, worker-drained load moves through.
ALTER TABLE imports.import_batch DROP CONSTRAINT IF EXISTS import_batch_status_check;
ALTER TABLE imports.import_batch ADD CONSTRAINT import_batch_status_check
    CHECK (status IN ('received','uploading','queued','validating','validated','processing',
                      'completed','failed','partially_completed','cancelled','reverting','reverted'));

ALTER TABLE imports.import_batch DROP CONSTRAINT IF EXISTS import_batch_mode_check;
ALTER TABLE imports.import_batch ADD CONSTRAINT import_batch_mode_check
    CHECK (mode IN ('preview','commit'));

CREATE INDEX IF NOT EXISTS idx_import_batch_entity
    ON imports.import_batch (target_entity, received_at DESC);

COMMENT ON COLUMN imports.import_batch.mode IS
  'preview = dry run: every row is validated and its verdict recorded, nothing is written. commit = the load.';
COMMENT ON COLUMN imports.import_batch.stage IS
  'Human-facing progress: received, uploading, queued, parsing, validating, applying, sequences, finalising, done.';

-- ---------------------------------------------------------------------------
-- 2. The row: its natural key, what it did, and what it produced
-- ---------------------------------------------------------------------------
ALTER TABLE imports.import_row
    ADD COLUMN IF NOT EXISTS natural_key  text,
    ADD COLUMN IF NOT EXISTS action       text,
    ADD COLUMN IF NOT EXISTS target_table text,
    ADD COLUMN IF NOT EXISTS target_id    uuid;

ALTER TABLE imports.import_row DROP CONSTRAINT IF EXISTS import_row_status_check;
ALTER TABLE imports.import_row ADD CONSTRAINT import_row_status_check
    CHECK (status IN ('pending','matched','unmatched','error','applied','skipped','created','valid','reverted'));

ALTER TABLE imports.import_row DROP CONSTRAINT IF EXISTS import_row_action_check;
ALTER TABLE imports.import_row ADD CONSTRAINT import_row_action_check
    CHECK (action IS NULL OR action IN ('insert','update','skip','error'));

-- Re-running a file asks "have I already applied this natural key?" — for the
-- whole register, not just this batch, so a corrected re-upload of an 80,000-row
-- file updates the twelve rows that changed instead of duplicating 80,000.
CREATE INDEX IF NOT EXISTS idx_import_row_natural_key
    ON imports.import_row (natural_key) WHERE natural_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_import_row_batch_status
    ON imports.import_row (batch_id, status);

COMMENT ON COLUMN imports.import_row.natural_key IS
  'The declared natural key for this row (assessment number, property number, legacy reference, …). The identity that makes a re-run an update rather than a duplicate.';

-- ---------------------------------------------------------------------------
-- 3. Chunked upload staging — the raw file, in slices
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS imports.import_chunk (
    batch_id    uuid    NOT NULL REFERENCES imports.import_batch(id) ON DELETE CASCADE,
    seq         integer NOT NULL,
    content     text    NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (batch_id, seq)
);
COMMENT ON TABLE imports.import_chunk IS
  'Raw uploaded file text, in the slices the browser sent. Concatenated in seq order by the worker, then dropped once the batch has been parsed into import_row — the rows are the record, the bytes are scaffolding.';

-- ---------------------------------------------------------------------------
-- 4. What the batch created — the undo log
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS imports.import_artifact (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id       uuid NOT NULL REFERENCES imports.import_batch(id) ON DELETE CASCADE,
    import_row_id  uuid REFERENCES imports.import_row(id) ON DELETE SET NULL,
    entity         citext NOT NULL,          -- the loader that wrote it ('property')
    table_name     text   NOT NULL,          -- 'property.property'
    record_id      uuid   NOT NULL,
    action         text   NOT NULL CHECK (action IN ('insert','update')),
    before_data    jsonb,                    -- prior values of the columns an update changed
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_import_artifact_batch ON imports.import_artifact (batch_id, id);
CREATE INDEX IF NOT EXISTS idx_import_artifact_record ON imports.import_artifact (table_name, record_id);

COMMENT ON TABLE imports.import_artifact IS
  'Every record a batch wrote, in write order. Revert walks it in reverse. An insert is undone by DELETE — and a foreign key from anything outside the batch will refuse that DELETE, which is the point: a load must not cascade over the work someone did on top of it.';

-- ---------------------------------------------------------------------------
-- 4b. Identifiers the file supplied, per batch
-- ---------------------------------------------------------------------------
-- A load that keeps a council's own assessment / property / customer / asset
-- numbers has filled a range the generator knows nothing about. Each chunk
-- records the highest identifier it saw per generator here; after the last chunk
-- the batch advances each generator past it, once. Kept on the batch rather than
-- in memory so a load that is interrupted and resumed still catches up.
CREATE TABLE IF NOT EXISTS imports.import_batch_sequence (
    batch_id       uuid   NOT NULL REFERENCES imports.import_batch(id) ON DELETE CASCADE,
    sequence_code  citext NOT NULL,
    max_value      text   NOT NULL,
    PRIMARY KEY (batch_id, sequence_code)
);

-- ---------------------------------------------------------------------------
-- 5. Legacy reference columns — a natural key for registers that have none
-- ---------------------------------------------------------------------------
-- Customers, debtors, creditors and assets are identified in a legacy system by
-- that system's own identifier. In ours they are identified by NAME, which is
-- neither unique nor stable ("J Smith" / "Smith, John" / "SMITH J"). Without
-- somewhere to put the council's identifier there is nothing to re-match on, so
-- a second run of the same file can only guess — and guessing on 80,000 rows is
-- how a register gets two of everybody.
ALTER TABLE property.customer    ADD COLUMN IF NOT EXISTS legacy_ref text;
ALTER TABLE property.ar_debtor   ADD COLUMN IF NOT EXISTS legacy_ref text;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS legacy_ref text;
ALTER TABLE property.asset       ADD COLUMN IF NOT EXISTS legacy_ref text;

-- Partial: only rows that actually carry a legacy identifier are constrained, so
-- every record created in the product from now on (legacy_ref NULL) is unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_legacy_ref
    ON property.customer (legacy_ref) WHERE legacy_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_debtor_legacy_ref
    ON property.ar_debtor (legacy_ref) WHERE legacy_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ap_creditor_legacy_ref
    ON property.ap_creditor (legacy_ref) WHERE legacy_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_legacy_ref
    ON property.asset (legacy_ref) WHERE legacy_ref IS NOT NULL;

COMMENT ON COLUMN property.customer.legacy_ref IS
  'The identifier this record had in the council''s previous system. Nullable, unique where present. It exists so a migration can be re-run: it is what makes the row findable on the second pass.';

-- ---------------------------------------------------------------------------
-- 6. Pushing a sequence past what was imported
-- ---------------------------------------------------------------------------
-- A council that keeps its legacy assessment, property, customer or asset
-- numbers has just filled a range the generator knows nothing about. The first
-- record created after go-live then collides with one already on a rate notice.
-- This advances a generator past a value that has been imported, taking the
-- generator's own prefix/suffix/padding into account and ignoring anything that
-- doesn't fit its shape (a council's alphanumeric legacy number can't be
-- compared to a counter, and pretending otherwise would move the counter to a
-- wrong place — so those are reported, not guessed at).
CREATE OR REPLACE FUNCTION meta.advance_sequence_past(p_code citext, p_value text)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
    v_rec  meta.sequence_generator%ROWTYPE;
    v_body text;
    v_num  bigint;
BEGIN
    SELECT * INTO v_rec FROM meta.sequence_generator WHERE code = p_code FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unknown sequence generator: %', p_code;
    END IF;
    v_body := btrim(coalesce(p_value, ''));
    IF v_body = '' THEN RETURN v_rec.next_value; END IF;

    -- strip the generator's prefix/suffix if this value carries them
    IF v_rec.prefix <> '' AND left(v_body, length(v_rec.prefix)) = v_rec.prefix THEN
        v_body := substr(v_body, length(v_rec.prefix) + 1);
    END IF;
    IF v_rec.suffix <> '' AND right(v_body, length(v_rec.suffix)) = v_rec.suffix THEN
        v_body := left(v_body, length(v_body) - length(v_rec.suffix));
    END IF;

    -- Only a pure-digit remainder is comparable to a counter.
    IF v_body !~ '^[0-9]+$' THEN RETURN v_rec.next_value; END IF;
    v_num := v_body::bigint;

    UPDATE meta.sequence_generator
       SET next_value = GREATEST(next_value, v_num + increment_by), updated_at = now()
     WHERE id = v_rec.id
    RETURNING next_value INTO v_num;
    RETURN v_num;
END;
$$;

COMMENT ON FUNCTION meta.advance_sequence_past(citext, text) IS
  'Advance a number generator past a value brought in by a migration, so the first record created after go-live cannot collide with one already printed on a rate notice. Values that do not match the generator''s shape leave it untouched.';

-- ---------------------------------------------------------------------------
-- 7. Bulk refresh of the two derived display columns
-- ---------------------------------------------------------------------------
-- property.owners_display and property.title_display are maintained by
-- per-row AFTER triggers on property_role / property_parcel / parcel. Those
-- triggers do one UPDATE per row, which is right for a screen and hopeless for
-- 100,000 properties — so the bulk path leaves them off and replays their effect
-- here, set-based, once. Same output, one statement.
CREATE OR REPLACE FUNCTION property.refresh_owners_bulk(p_ids uuid[])
RETURNS void LANGUAGE sql AS $$
  UPDATE property.property p
     SET owners_display = d.names
    FROM (SELECT t.id,
                 (SELECT string_agg(c.full_name, ' & ' ORDER BY c.full_name)
                    FROM property.property_role r
                    JOIN property.customer c ON c.id = r.customer_id
                   WHERE r.property_id = t.id AND r.is_current AND r.role = 'owner') AS names
            FROM unnest(p_ids) AS t(id)) d
   WHERE p.id = d.id AND p.owners_display IS DISTINCT FROM d.names;
$$;

CREATE OR REPLACE FUNCTION property.refresh_title_bulk(p_ids uuid[])
RETURNS void LANGUAGE sql AS $$
  UPDATE property.property p
     SET title_display = d.titles
    FROM (SELECT t.id,
                 (SELECT string_agg(pa.formatted_title, ', ' ORDER BY pa.formatted_title)
                    FROM property.property_parcel pp
                    JOIN property.parcel pa ON pa.id = pp.parcel_id
                   WHERE pp.property_id = t.id AND pa.status = 'active') AS titles
            FROM unnest(p_ids) AS t(id)) d
   WHERE p.id = d.id AND p.title_display IS DISTINCT FROM d.titles;
$$;

-- ---------------------------------------------------------------------------
-- 8. WHICH TRIGGERS THE FAST PATH MAY SKIP — the deliberate list
-- ---------------------------------------------------------------------------
-- The set-based loader runs with `session_replication_role = replica`, which
-- turns off ORIGIN triggers. That is how a 100,000-row load takes seconds instead
-- of twenty minutes. It is also, unmanaged, how a register ends up subtly wrong:
-- the same switch that skips the per-row audit trigger skips the trigger that
-- composes a property's address.
--
-- So the triggers that maintain a DERIVED COLUMN — a value the rest of the
-- system reads and no loader supplies — are marked ENABLE ALWAYS. They fire
-- under replica role too. They are all cheap BEFORE triggers on the row being
-- written; none of them issue a query per row except the two address/display
-- ones, which look up a street or a suburb the load has already cached.
--
-- What stays ORIGIN (i.e. skipped by the fast path), and why that is safe:
--   * audit.log_change on property, customer, rate_assessment, parcel,
--     property_role, assessment_arrears — 100,000 audit rows recording "a
--     migration inserted this" is not an audit trail, it is a copy of the file.
--     The batch writes ONE audit summary row naming the file, the operator, the
--     counts and the batch id; imports.import_row keeps the per-row detail, which
--     is a better record than the audit log would have been.
--   * property.trg_property_assessment — auto-creates a rate assessment for every
--     new property. Correct on a screen, catastrophic during a migration: the
--     council is about to load its OWN assessments, with their own numbers, and
--     this would give every property a second, invented one first.
--   * property.trg_role_owners and property.trg_link_title — they maintain
--     owners_display / title_display one property at a time. Replayed set-based
--     by refresh_owners_bulk / refresh_title_bulk above.
-- `session_replication_role = replica` needs a superuser connection. LGERP ships
-- connecting as the database owner, so it normally has it — but a council that
-- hardened their install may not, and the loader must still be CORRECT there,
-- only slower. The one trigger whose suppression is required for correctness
-- rather than speed is the property→assessment auto-create: a migration is about
-- to load the council's own assessments, with their own numbers, and this would
-- give every property an invented one first. So it also honours a session flag,
-- which needs no special privilege.
CREATE OR REPLACE FUNCTION property.trg_property_assessment()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  -- Set by the migration loader for the duration of its transaction.
  IF coalesce(current_setting('app.bulk_load', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM property.rate_assessment WHERE property_id = NEW.id) THEN
    INSERT INTO property.rate_assessment (assessment_number, property_id, status, effective_date, balance)
    VALUES (meta.next_sequence_value('RATE_ASSESSMENT_NUMBER'), NEW.id, 'active', current_date, 0);
  END IF;
  RETURN NEW;
END; $fn$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('property.property',        'trg_property_address'),        -- composes formatted_address
      ('property.property',        'trg_property_ts'),             -- created_at / updated_at
      ('property.property',        'trg_property_version'),        -- optimistic-concurrency row_version
      ('property.customer',        'trg_customer_name'),           -- composes full_name
      ('property.customer',        'trg_customer_ts'),
      ('property.customer',        'trg_customer_version'),
      ('property.street',          'trg_street_display'),          -- composes full_name/suburb_name/postcode
      ('property.street',          'trg_street_ts'),
      ('property.suburb',          'trg_suburb_ts'),
      ('property.rate_assessment', 'trg_rateasmt_ts'),
      ('property.rate_assessment', 'trg_assessment_primary_link'), -- maintains rate_assessment_property
      ('property.parcel',          'trg_parcel_title'),            -- composes formatted_title
      ('property.parcel',          'trg_parcel_ts'),
      ('property.ar_debtor',       'trg_ardebtor_ts'),
      ('property.ap_creditor',     'trg_apcreditor_ts'),
      ('property.asset',           'trg_asset_ts'),
      ('property.gl_account',      'trg_glaccount_ts'),
      ('property.assessment_arrears','trg_arrears_ts')
    ) AS t(tbl, trg)
  LOOP
    IF EXISTS (SELECT 1 FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
                WHERE c.oid = r.tbl::regclass AND g.tgname = r.trg AND NOT g.tgisinternal) THEN
      EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER %I', r.tbl, r.trg);
    END IF;
  END LOOP;
END $$;

-- rate_assessment_property is maintained by trg_assessment_primary_link, which is
-- now ENABLE ALWAYS. Existing rows loaded by the command-line rate-roll ETL (which
-- ran under replica role before this change) never got their link, so the staff
-- Assessment screen showed them with no property and no owner — it reads the link
-- table, not rate_assessment.property_id. Backfill them.
INSERT INTO property.rate_assessment_property (assessment_id, property_id, is_primary)
SELECT ra.id, ra.property_id, true
  FROM property.rate_assessment ra
 WHERE ra.property_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM property.rate_assessment_property rap
                    WHERE rap.assessment_id = ra.id AND rap.property_id = ra.property_id)
ON CONFLICT (assessment_id, property_id) DO NOTHING;
