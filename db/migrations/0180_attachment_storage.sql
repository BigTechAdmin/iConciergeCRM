-- =============================================================================
-- 0180_attachment_storage.sql
--
-- Lets an attachment's BYTES live somewhere other than the database, without
-- changing the default and without migrating anything that already exists.
--
-- Why: uploaded files — resident photos above all — are the fastest-growing data
-- in the system. A phone photo is 3–5 MB, and stored inline as `bytea` they
-- bloat every base backup and every WAL segment, so the backup window and the
-- restore time grow with photographs rather than with records. At 100,000
-- residents that is the largest single data-layer problem LGERP has.
--
-- How: each attachment row records WHERE its bytes are. Reads follow the row,
-- never the current configuration — so a council can switch to object storage
-- and every file uploaded before the switch keeps working, with no migration and
-- no window in which a file is unreachable. Changing back is equally safe.
--
-- The default is unchanged: with nothing configured, bytes go in the `data`
-- column exactly as before, and a council on a single machine sees no
-- difference. See ATTACHMENT_STORAGE in .env.example.
--
-- Additive and idempotent.
-- =============================================================================

-- property.attachment already carries `storage` and `storage_path` (from
-- 0003_property_core.sql) with a CHECK tying them together — the column set was
-- designed for this from the start, but nothing ever wrote anything except
-- 'database', so the branch was dead code. It is now live and needs no change
-- here.

-- property.sr_attachment is the high-volume table: every resident-reported photo
-- lands here.
ALTER TABLE property.sr_attachment
  ADD COLUMN IF NOT EXISTS storage     text NOT NULL DEFAULT 'database',
  ADD COLUMN IF NOT EXISTS storage_key text;

-- `data` was NOT NULL, which is exactly right while the database is the only
-- store and exactly wrong once it is not. Relax it, then re-assert the real
-- invariant with a CHECK: the bytes must be in precisely one place, and a row
-- can never claim to be somewhere it is not.
ALTER TABLE property.sr_attachment ALTER COLUMN data DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sr_attachment_storage_ck') THEN
    ALTER TABLE property.sr_attachment
      ADD CONSTRAINT sr_attachment_storage_ck CHECK (
        (storage = 'database'     AND data IS NOT NULL AND storage_key IS NULL) OR
        (storage IN ('filesystem','object_store') AND storage_key IS NOT NULL AND data IS NULL)
      );
  END IF;
END $$;

-- Finding externally-stored files is an administrative need (auditing what is
-- out there, cleaning up orphans after a restore); partial so it costs nothing
-- while every row is still 'database'.
CREATE INDEX IF NOT EXISTS idx_sr_attachment_external
    ON property.sr_attachment (storage) WHERE storage <> 'database';
