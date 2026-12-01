-- =============================================================================
-- 0209_attachment_encryption.sql
--
-- Makes room for encryption at rest on ATTACHMENT BYTES, and records how far a
-- council has got with converting the files it already had.
--
-- WHAT THIS MIGRATION DOES NOT DO, AND WHY
-- -----------------------------------------------------------------------------
-- It does not encrypt anything. It cannot: the key is deliberately not in the
-- database (see apps/api/src/identity/secret-vault.ts), so no SQL statement can
-- reach it — which is the entire reason the encryption is worth having. The
-- encryption happens in the application, in apps/api/src/storage/blob-crypto.ts.
--
-- It also does not rewrite a single existing row, and that is a decision rather
-- than an omission. A council upgrading has years of resident photographs in
-- property.sr_attachment: tens or hundreds of gigabytes of TOASTed bytea. An
-- UPDATE across that table would rewrite every one of those pages, write all of
-- it again to the WAL, take hours, hold the upgrade window open for the whole
-- time, and leave a half-converted table behind if it were interrupted — all
-- during the one operation a council is most anxious about. So the read path
-- handles both forms (a buffer is decrypted if it is sealed and returned as-is
-- if it is not), new uploads are sealed from the moment the setting is on, and
-- the history is converted afterwards, deliberately, in bounded batches, by
-- POST /api/admin/attachments/encrypt.
--
-- WHAT IT DOES DO
-- -----------------------------------------------------------------------------
-- 1. Widens the thumbnail size CHECK. A sealed blob is exactly 45 bytes longer
--    than its plaintext ('LGB1' + version + key id + IV + GCM tag). The existing
--    constraint caps thumb_data at 65536 bytes, which is the same ceiling the
--    extractor enforces on the PLAINTEXT — so a thumbnail that is legally 64 KB
--    becomes 65581 bytes once sealed and the INSERT fails. The failure would be
--    rare enough to survive testing and land on a resident uploading a photo.
--    The new ceiling is 65536 + 64: the real invariant is still "a thumbnail is
--    small", and the envelope is storage's overhead, not the council's data.
--
-- 2. Adds platform.attachment_encryption_state, one row, so the sweep is
--    resumable and its progress is answerable from the database rather than from
--    somebody's memory of what they ran last week. It holds no key material and
--    never will — only counts, timestamps and the 12-hex FINGERPRINT of the key
--    the sweep last sealed under, which is enough to answer "is this council
--    fully converted to the current key?" and useless for anything else.
--
-- Additive and idempotent.
-- =============================================================================

-- --- 1. The thumbnail ceiling -----------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sr_attachment_thumb_ck') THEN
    ALTER TABLE property.sr_attachment DROP CONSTRAINT sr_attachment_thumb_ck;
  END IF;
  ALTER TABLE property.sr_attachment
    ADD CONSTRAINT sr_attachment_thumb_ck CHECK (
      -- 65536 is the plaintext ceiling the extractor enforces; the extra 64
      -- bytes is headroom for the 45-byte encryption envelope, so that a
      -- thumbnail which is legal unencrypted stays legal encrypted.
      thumb_data IS NULL OR (octet_length(thumb_data) <= 65600 AND thumb_content_type IS NOT NULL)
    );
END $$;

-- --- 2. Remembering that an EXTERNALLY stored file is sealed ----------------
--
-- When bytes live in the database, "is this file encrypted, and under which
-- key?" is answerable from the first seventeen bytes of the column. When they
-- live on an NFS share or in an S3 bucket it is not answerable at all without
-- fetching the object — and a conversion sweep that has to download every
-- photograph merely to discover it has already converted it would re-download
-- the same first two hundred files for ever and never finish.
--
-- So the row remembers: the fingerprint of the key the external object is sealed
-- under, or NULL for an object written before encryption was switched on. It is
-- a fingerprint, not key material — the same 12-hex value the secrets
-- administration page shows.
--
-- Only the two tables that can store bytes externally need it.
ALTER TABLE property.sr_attachment ADD COLUMN IF NOT EXISTS storage_sealed text;
ALTER TABLE property.attachment    ADD COLUMN IF NOT EXISTS storage_sealed text;

-- --- 3. Where the conversion sweep has got to -------------------------------
CREATE TABLE IF NOT EXISTS platform.attachment_encryption_state (
    id                integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    -- The 12-hex fingerprint of the key the last sweep sealed under. NOT key
    -- material — it is a truncated hash of the key, the same value shown on the
    -- secrets administration page, and it exists so that "have we finished
    -- re-sealing after the rotation?" has an answer.
    last_key_id       text,
    -- Rolling totals across every run of the sweep, so a council can see that
    -- work is happening without keeping a terminal open.
    sealed_total      bigint      NOT NULL DEFAULT 0,
    last_run_at       timestamptz,
    last_run_sealed   integer     NOT NULL DEFAULT 0,
    -- Set when a run finished with nothing left to do. Cleared by a key
    -- rotation, because rotation makes every previously-sealed file out of date
    -- again with respect to the active key.
    completed_at      timestamptz,
    updated_at        timestamptz NOT NULL DEFAULT now()
);

INSERT INTO platform.attachment_encryption_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

COMMENT ON TABLE platform.attachment_encryption_state IS
  'Progress of the attachment encryption sweep. Contains no key material — last_key_id is a fingerprint. See apps/api/src/storage/attachment-crypto.service.ts.';
