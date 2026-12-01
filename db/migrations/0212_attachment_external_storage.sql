-- =============================================================================
-- 0212_attachment_external_storage.sql
--
-- Finishes the job 0180 started: EVERY table that stores an uploaded file can
-- now hold its bytes outside the database, and there is somewhere to record the
-- progress of moving what is already there.
--
-- WHY THIS, AND WHY BEFORE THE BULK DOCUMENT IMPORTER
-- -----------------------------------------------------------------------------
-- 0180 made `property.sr_attachment` and `property.attachment` pluggable and
-- left the other four alone: HR and WHS documents, waste photos, knowledge-base
-- files and the venue certificate of currency. The setting existed, an
-- administrator could configure a file share, and four kinds of file went into
-- the database anyway. That is worse than not offering the setting, because the
-- administrator reasonably believes it applied to everything.
--
-- The order matters more than the change. A council about to migrate decades of
-- scanned certificates, DA files and correspondence is about to multiply its
-- byte volume by a large number. Landing all of it in `bytea` and moving it out
-- afterwards means: one enormous UPDATE that rewrites every page and writes the
-- whole lot to the WAL a second time, a nightly pg_dump that has already grown
-- from minutes to hours, and fourteen rotations of a dump that each contain the
-- entire document history. Landing it in the right place first costs nothing.
--
-- WHAT IS DELIBERATELY NOT HERE: property.sr_attachment.thumb_data
-- -----------------------------------------------------------------------------
-- The list thumbnail STAYS IN THE DATABASE in every mode, and that is a decision
-- rather than an omission. A thumbnail is read on every render of every list
-- card; the resident's "my requests" screen inlines up to six of them in one
-- query. Move them to a share and that one query becomes one query plus six
-- round trips to an NFS mount or an S3 bucket — the screen gets slow in a new
-- way instead of the old one, and it gets slow on the mobile path, which is the
-- one that matters most. They are also small and BOUNDED: the CHECK constraint
-- caps a thumbnail at 65,600 bytes, so a hundred thousand of them is about
-- 6 GB even in the worst case, against hundreds of gigabytes of originals. The
-- thing external storage is for — unbounded growth that swamps the backup — is
-- not true of them.
--
-- So: the PHOTOGRAPH may live on a share; its thumbnail does not. Both are
-- encrypted on the same terms (they are the same picture), each under its own
-- column name in the AAD so one can never be substituted for the other.
--
-- Additive and idempotent. Nothing is rewritten. The default does not change:
-- with nothing configured, every one of these columns says 'database' and the
-- bytes go where they have always gone.
-- =============================================================================

-- --- 1. The four remaining attachment tables --------------------------------
--
-- Same three columns and the same invariant everywhere: the bytes are in
-- EXACTLY ONE PLACE, and a row can never claim to be somewhere it is not.
--
--   storage         'database' | 'filesystem' | 'object_store'
--   storage_key     where it is in that store (NULL for 'database')
--   storage_sealed  the 12-hex FINGERPRINT of the encryption key an EXTERNAL
--                   object is sealed under. Not key material. It exists because
--                   a bytea can be asked what sealed it by reading its first
--                   seventeen bytes and an object in a bucket cannot, so a
--                   conversion sweep would otherwise re-download the same two
--                   hundred files for ever. See 0209.

ALTER TABLE property.hr_document
  ADD COLUMN IF NOT EXISTS storage        text NOT NULL DEFAULT 'database',
  ADD COLUMN IF NOT EXISTS storage_key    text,
  ADD COLUMN IF NOT EXISTS storage_sealed text;

ALTER TABLE property.waste_attachment
  ADD COLUMN IF NOT EXISTS storage        text NOT NULL DEFAULT 'database',
  ADD COLUMN IF NOT EXISTS storage_key    text,
  ADD COLUMN IF NOT EXISTS storage_sealed text;

ALTER TABLE property.kb_attachment
  ADD COLUMN IF NOT EXISTS storage        text NOT NULL DEFAULT 'database',
  ADD COLUMN IF NOT EXISTS storage_key    text,
  ADD COLUMN IF NOT EXISTS storage_sealed text;

-- `data` was NOT NULL on waste_attachment and kb_attachment, which is exactly
-- right while the database is the only store and exactly wrong once it is not.
ALTER TABLE property.waste_attachment ALTER COLUMN data DROP NOT NULL;
ALTER TABLE property.kb_attachment    ALTER COLUMN data DROP NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hr_document','waste_attachment','kb_attachment']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = t || '_storage_ck') THEN
      EXECUTE format($f$
        ALTER TABLE property.%1$I
          ADD CONSTRAINT %2$I CHECK (
            (storage = 'database' AND storage_key IS NULL) OR
            (storage IN ('filesystem','object_store') AND storage_key IS NOT NULL AND data IS NULL)
          )$f$, t, t || '_storage_ck');
    END IF;
  END LOOP;
END $$;

-- Note the asymmetry with sr_attachment's constraint, and it is deliberate:
-- these three do NOT assert `data IS NOT NULL` for the database case. All three
-- tables already contain, or can contain, rows whose file has been destroyed by
-- a privacy erasure — the erasure NULLs the bytes and keeps the row so the
-- council still knows a file was there and that it went. Asserting the column
-- is populated would make this migration fail on exactly the councils that have
-- exercised a resident's rights.

-- Finding externally-stored files is an administrative need — auditing what is
-- out there, and finding rows whose file is missing after a restore. Partial, so
-- it costs nothing while every row still says 'database'.
CREATE INDEX IF NOT EXISTS idx_hr_document_external       ON property.hr_document      (storage) WHERE storage <> 'database';
CREATE INDEX IF NOT EXISTS idx_waste_attachment_external  ON property.waste_attachment (storage) WHERE storage <> 'database';
CREATE INDEX IF NOT EXISTS idx_kb_attachment_external     ON property.kb_attachment    (storage) WHERE storage <> 'database';
CREATE INDEX IF NOT EXISTS idx_attachment_external        ON property.attachment       (storage) WHERE storage <> 'database';

-- --- 2. The venue certificate of currency -----------------------------------
--
-- property.venue_booking is not an attachment table — it is the booking, with
-- one document hanging off it — so the columns are prefixed rather than named
-- `storage`, which would read as "where the booking is stored".
ALTER TABLE property.venue_booking
  ADD COLUMN IF NOT EXISTS insurance_storage        text NOT NULL DEFAULT 'database',
  ADD COLUMN IF NOT EXISTS insurance_storage_key    text,
  ADD COLUMN IF NOT EXISTS insurance_storage_sealed text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'venue_booking_insurance_storage_ck') THEN
    ALTER TABLE property.venue_booking
      ADD CONSTRAINT venue_booking_insurance_storage_ck CHECK (
        (insurance_storage = 'database' AND insurance_storage_key IS NULL) OR
        (insurance_storage IN ('filesystem','object_store') AND insurance_storage_key IS NOT NULL AND insurance_doc IS NULL)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_venue_booking_insurance_external
    ON property.venue_booking (insurance_storage) WHERE insurance_storage <> 'database';

-- --- 3. Where the RELOCATION has got to -------------------------------------
--
-- The mirror of platform.attachment_encryption_state (0209), and for the same
-- reason: moving a council's file history between stores is hours of work that
-- must be resumable, restartable and answerable from the database rather than
-- from somebody's memory of what they ran last week.
--
-- It holds counts and timestamps. No key material, no file names, no personal
-- information of any kind — `last_error` is a storage error ("no space left on
-- device", "HTTP 403"), truncated, and never a file's contents.
CREATE TABLE IF NOT EXISTS platform.attachment_relocation_state (
    id                integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    -- 'external' (database → share/bucket) or 'database' (back again).
    last_direction    text,
    -- Where 'external' meant, at the time: 'filesystem' or 'object_store', and
    -- the directory or bucket. A restore that finds rows pointing at a share
    -- nobody remembers configuring can at least read this.
    last_target       text,
    last_location     text,
    moved_total       bigint      NOT NULL DEFAULT 0,
    bytes_total       bigint      NOT NULL DEFAULT 0,
    last_run_at       timestamptz,
    last_run_moved    integer     NOT NULL DEFAULT 0,
    last_run_failed   integer     NOT NULL DEFAULT 0,
    last_error        text,
    -- Set when a run finished with nothing left to move in that direction.
    completed_at      timestamptz,
    updated_at        timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform.attachment_relocation_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

COMMENT ON TABLE platform.attachment_relocation_state IS
  'Progress of moving attachment bytes between the database and an external store. Counts and timestamps only. See apps/api/src/storage/attachment-relocation.service.ts.';

-- --- 4. The last consistency check ------------------------------------------
--
-- THE PROBLEM THIS EXISTS FOR.
--
-- While attachments are in the database, one pg_dump and one pg_restore cover
-- everything and a row and its bytes can never disagree. External storage breaks
-- that, permanently: the database and the file store are two systems with two
-- clocks. Restore the database to Tuesday with the share at Thursday and you get
-- rows pointing at files that do not exist. Restore the share to Tuesday with
-- the database at Thursday and you get files nothing references, plus rows that
-- have lost their file.
--
-- Nothing in PostgreSQL can notice this. So it is checked deliberately, cheaply
-- and often, and the answer is written down here so the watchdog can go red on
-- it without re-running the check on every tick.
--
-- Findings are stored as jsonb, bounded to a sample, and carry table names, row
-- ids and storage keys — NOT file names and not file contents. A storage key is
-- a council-scoped UUID path; it names nobody.
CREATE TABLE IF NOT EXISTS platform.attachment_store_check (
    id                integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    ran_at            timestamptz,
    -- The store as it was when the check ran, so an operator reading a red
    -- health screen knows WHICH store was being talked about.
    store_kind        text,
    store_location    text,
    rows_checked      integer     NOT NULL DEFAULT 0,
    rows_external     integer     NOT NULL DEFAULT 0,
    -- A row says its file is on the share; the file is not there. The resident's
    -- only copy, as far as this system is concerned.
    missing_files     integer     NOT NULL DEFAULT 0,
    -- A file is on the share; no row points at it. Storage cost and, worse, an
    -- undeleted copy of something a privacy erasure was supposed to destroy.
    orphan_files      integer     NOT NULL DEFAULT 0,
    -- The file is there but is not the size the row says it is.
    size_mismatches   integer     NOT NULL DEFAULT 0,
    -- Set when the store could not be enumerated, so `orphan_files` is "not
    -- known" rather than "zero". The difference matters.
    orphans_checked   boolean     NOT NULL DEFAULT false,
    ok                boolean     NOT NULL DEFAULT true,
    findings          jsonb       NOT NULL DEFAULT '[]'::jsonb,
    note              text,
    updated_at        timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform.attachment_store_check (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

COMMENT ON TABLE platform.attachment_store_check IS
  'Result of the last attachment store consistency check: rows whose file is missing, files with no row, and size mismatches. See apps/api/src/storage/attachment-consistency.service.ts.';

-- --- 5. What the backup actually covered ------------------------------------
--
-- platform.backup_run already answers "did last night's backup run?". Once
-- attachments can live outside the database that is no longer the same question
-- as "is last night's backup enough to restore from", and the gap between the
-- two is invisible until the day somebody needs it.
--
-- So a backup records WHAT IT COVERED. `attachment_storage` is the mode that was
-- actually in force (derived from the rows, not from a configuration file that
-- may have been edited since), `attachment_location` is where those bytes are,
-- `external_files` is how many of them the dump does NOT contain, and
-- `attachments_covered` is the honest verdict: true when the dump is the whole
-- backup, false when something else must be copied for the restore to work.
ALTER TABLE platform.backup_run
  ADD COLUMN IF NOT EXISTS attachment_storage  text,
  ADD COLUMN IF NOT EXISTS attachment_location text,
  ADD COLUMN IF NOT EXISTS external_files      bigint,
  ADD COLUMN IF NOT EXISTS attachments_covered boolean;

COMMENT ON COLUMN platform.backup_run.attachments_covered IS
  'FALSE means this dump is not a complete backup: attachment bytes live outside the database and are not in this file. See backup-windows.ps1.';
