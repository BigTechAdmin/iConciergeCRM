-- =============================================================================
-- 0213_document_migration.sql
--
-- The three columns a BULK DOCUMENT LOAD needs on property.attachment, so that a
-- council's decades of scanned material — s10.7 certificates, DA files,
-- correspondence, property photographs, hardship applications, rate-notice
-- copies — can be brought across the same way every other dataset is: a natural
-- key, an upsert, a dry run, per-row errors and a revert.
--
-- WHY A COLUMN AT ALL, RATHER THAN A LEDGER LOOKUP
-- -----------------------------------------------------------------------------
-- Every loader in this product is re-runnable because the register itself
-- carries the identity the file was loaded under: property_number,
-- assessment_number, customer_number, legacy_ref. Nothing on property.attachment
-- carried one — a file was identified by nothing except its own uuid — so the
-- ONLY way to re-run a manifest was to load every file a second time. On a
-- 200 GB document set that is not a slow re-run, it is a second 200 GB.
--
-- `source_ref` is that identity: the natural key of the manifest row that
-- produced this attachment, stored verbatim, e.g.
--
--     property:P100001|scans/certificates/P100001-s107.pdf
--
-- It embeds the record the file was attached to AND the path it came from, so
-- the same scan filed against two properties is two rows (which is correct — a
-- shared plan of subdivision genuinely belongs to both), and re-running the same
-- manifest matches every row instead of duplicating it.
--
-- NULL for every attachment a person uploaded through the product, which is why
-- the unique index is partial: hand-uploaded files have no manifest identity and
-- must never be forced to invent one.
--
-- WHY document_date
-- -----------------------------------------------------------------------------
-- `created_at` on a migrated document means "the night of the cutover", which is
-- true and useless: a council looking at a property file wants the date on the
-- certificate, not the date we copied it. The manifest can supply it, the
-- register keeps it, and the import sets `created_at` to it as well when it is
-- given — so the existing documents list, which orders and shows `created_at`,
-- reads as a document register rather than as an import log. Where the manifest
-- says nothing, both fall back to the load time exactly as before.
--
-- WHY source_system
-- -----------------------------------------------------------------------------
-- A council does not migrate from one system. Certificates come out of the
-- property system, DA files out of the planning system, correspondence out of
-- the records system, and they arrive in three passes over months. When somebody
-- asks in 2029 "where did this come from", the answer has to be on the row: the
-- migration ledger holding it is redacted after thirty days by design.
--
-- Additive and idempotent. Nothing is rewritten and no default changes.
-- =============================================================================

ALTER TABLE property.attachment
  ADD COLUMN IF NOT EXISTS source_ref    text,
  ADD COLUMN IF NOT EXISTS source_system text,
  ADD COLUMN IF NOT EXISTS document_date date;

-- The upsert key. Partial, so the hundreds of thousands of hand-uploaded files
-- that have no manifest identity cost nothing and are not constrained.
CREATE UNIQUE INDEX IF NOT EXISTS uq_attachment_source_ref
    ON property.attachment (source_ref) WHERE source_ref IS NOT NULL;

-- "Show me everything this council migrated, and everything from that one
-- system" — the question asked after a cutover when a batch of scans turns out
-- to have been indexed against the wrong register.
CREATE INDEX IF NOT EXISTS idx_attachment_source_system
    ON property.attachment (source_system) WHERE source_system IS NOT NULL;

COMMENT ON COLUMN property.attachment.source_ref IS
  'The natural key of the migration manifest row that produced this file (record + source path). NULL for anything uploaded through the product. Unique, and what makes re-running a document manifest an upsert rather than a second copy of the whole document set.';
COMMENT ON COLUMN property.attachment.source_system IS
  'The legacy system this document was migrated out of, as declared on the manifest. NULL for anything uploaded through the product.';
COMMENT ON COLUMN property.attachment.document_date IS
  'The date ON the document, not the date it was loaded. Supplied by the manifest; also written to created_at so the existing documents list reads as a document register.';
