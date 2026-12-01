-- =============================================================================
-- 0214_record_metadata.sql
--
-- WHAT AN EDRMS ACTUALLY ACCEPTS, AND WHY THIS EXISTS BEFORE ANY ADAPTER DOES.
--
-- Most NSW councils already run an EDRMS — Content Manager most often, then
-- Objective, TechnologyOne, SharePoint with a records layer. For those councils
-- LGERP is not the document repository. The built-in repository (0180, 0209,
-- 0212, 0213) exists for the councils that have no EDRMS, and for THEM it must
-- not become a trap: the day they buy one, moving twenty years of LGERP-held
-- documents into it has to be an operation rather than a project.
--
-- The instinct is that this is a bytes problem. It is not. Copying four hundred
-- thousand files onto a share is an afternoon. An EDRMS does not accept files —
-- it accepts RECORDS, and a record needs a title, a date of creation (not of
-- upload), an author, a classification, a container, a security marking and a
-- disposal class. Up to this migration LGERP stored `file_name`, `mime_type`,
-- `byte_size`, `uploaded_by` and `created_at`. That is a file store. On the day
-- of the migration somebody would have to invent the rest for every document,
-- one at a time, and the council would pay a records consultant for a year.
--
-- THIS IS THE ONE PART THAT CANNOT BE DONE LATER
-- -----------------------------------------------------------------------------
-- Every other piece of EDRMS work — the export, the capture queue, the wire
-- adapter — can be built in a year's time and applied retrospectively to
-- everything the council holds. Metadata cannot. A document filed today without
-- a title, a document date and a classification is a document somebody has to
-- describe BY HAND later, and there is no code that fixes that afterwards. So
-- this migration comes first, before the export it feeds and long before any
-- adapter, and it is the reason the EDRMS work was started now rather than when
-- the first council asks.
--
-- CAPTURED FOR EVERY COUNCIL, EDRMS OR NOT
-- -----------------------------------------------------------------------------
-- Nothing here is conditional on having an EDRMS configured. A council with no
-- EDRMS is simply one whose records are not being pushed anywhere yet; their
-- metadata is captured on exactly the same terms, which is what makes the offer
-- to them honest — choosing LGERP as the repository does not cost them the
-- option of buying an EDRMS later.
--
-- WHY A SIDECAR TABLE AND NOT COLUMNS ON EACH BLOB TABLE
-- -----------------------------------------------------------------------------
-- There are seven blob columns across six tables (attachment-columns.ts). Adding
-- fourteen columns to each of six tables is six migrations, six sets of writes,
-- six places for the next table to be forgotten — which is exactly how
-- `hr_document`, `waste_attachment`, `kb_attachment` and the venue certificate
-- ended up outside external storage until 0212 went back for them.
--
-- So the key here is the SAME identity the encryption already uses as its AAD:
-- (table, column, row). Anything that can be sealed can be described, the two
-- lists cannot drift, and a seventh blob column gets records metadata by
-- appearing in BLOB_COLUMNS rather than by anyone remembering.
--
-- Additive and idempotent. No existing column changes and no default changes.
-- =============================================================================

-- --- 1. The classification map ----------------------------------------------
/**
 * WHAT A RECORDS MANAGER CONFIGURES ONCE, SO NO OFFICER EVER TYPES A THESAURUS
 * TERM.
 *
 * The design decision worth defending: classification is DERIVED, never typed.
 * An officer attaching a certificate to a DA should not be shown a function /
 * activity list — they will pick the first plausible entry, and a register full
 * of plausible-but-wrong classifications is worse than one with none, because it
 * looks finished.
 *
 * What the officer already told us is enough: WHICH REGISTER they are in, and
 * WHAT KIND of document it is. Those two facts map to a class. The council's
 * records manager sets that map up at implementation, in their own thesaurus
 * terms and against their own disposal authority — LGERP ships a starting map
 * and has no opinion about what belongs in it.
 *
 * `document_type IS NULL` is the default row for a register: what applies when
 * the document type is not one the map names. Every register must have one, so
 * that a classification always exists and nothing lands unclassified by
 * accident.
 */
CREATE TABLE IF NOT EXISTS platform.record_class_map (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  register_code    text NOT NULL,
  -- NULL = the fallback for this register. See the two partial indexes below.
  document_type    text,
  -- The function / activity term, in the council's own thesaurus.
  record_class     text NOT NULL,
  -- The retention and disposal authority reference this class falls under.
  disposal_class   text,
  -- Overrides the marking derived from the record itself, when a whole class is
  -- more sensitive than its register (an HR file inside the staff register).
  security_marking text,
  -- How the EDRMS container is named, with {ref} replaced by the business
  -- reference — 'Property {ref}' becomes 'Property P100001'.
  container_pattern text,
  note             text,
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT record_class_marking_chk CHECK (
    security_marking IS NULL
    OR security_marking IN ('public','council','confidential','closed_session'))
);

-- TWO PARTIAL INDEXES, NOT ONE COMPOSITE UNIQUE.
--
-- `UNIQUE (register_code, document_type)` does not do what it reads like: in
-- PostgreSQL NULL does not collide with itself, so it would happily accept
-- fifteen fallback rows for the same register and the lookup would then depend
-- on which one came back first. The same trap as 0179 and 0198.
CREATE UNIQUE INDEX IF NOT EXISTS uq_record_class_typed
    ON platform.record_class_map (register_code, document_type)
    WHERE document_type IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_record_class_default
    ON platform.record_class_map (register_code)
    WHERE document_type IS NULL;

-- --- 2. The records metadata sidecar ----------------------------------------
CREATE TABLE IF NOT EXISTS platform.record_metadata (
  -- The AAD identity from attachment-columns.ts, verbatim. See the header.
  blob_table       text NOT NULL,
  blob_column      text NOT NULL,
  row_id           uuid NOT NULL,

  -- ---- What an EDRMS asks for -------------------------------------------
  /**
   * A default that is right nine times in ten is what makes this survive contact
   * with a busy officer. 's10.7 certificate — 12 Smith Street — 14/08/2019' is
   * composed from the register, the business reference and the document date;
   * the officer may correct it and rarely needs to.
   */
  title            text NOT NULL,
  /**
   * The date ON the document, not the date it was uploaded. `created_at` on a
   * migrated document means "the night of the cutover" — true and useless.
   * Already carried by property.attachment since 0213; this is where it lives
   * for every other blob column.
   */
  document_date    date,
  -- The person or external party the document came FROM. Not the uploader.
  author           text,
  registered_by    uuid REFERENCES platform.app_user(id),
  registered_at    timestamptz NOT NULL DEFAULT now(),

  -- ---- What decides the classification ------------------------------------
  register_code    text NOT NULL,
  document_type    text,
  record_class     text,
  disposal_class   text,
  security_marking text NOT NULL DEFAULT 'council',

  /**
   * The record this document belongs to as a BUSINESS reference — property
   * number, assessment number, customer number, service request reference — not
   * a uuid. This is what becomes the EDRMS container, and it is the only part of
   * this row that is meaningful outside LGERP's own database.
   */
  external_container text,

  -- ---- Where it came from, where it went ----------------------------------
  source_system    text,
  source_reference text,

  /**
   * WHICH SYSTEM OWNS THE DISPOSAL. The single column that stops the split-brain.
   *
   * Two systems independently applying disposal to the same record is the
   * failure that ends up in an audit finding. Once custody passes to the EDRMS:
   * LGERP's retention sweep must skip this document, an erasure or GIPA action
   * is REPORTED rather than executed (LGERP cannot destroy what it does not
   * hold), and any copy LGERP keeps is a cache — purgeable at any time without a
   * disposal event, because a cache is not a record.
   *
   * 'lgerp' until something has actually been captured. Never set optimistically.
   */
  custodian        text NOT NULL DEFAULT 'lgerp',
  edrms_record_number text,
  edrms_uri        text,
  edrms_captured_at timestamptz,

  /**
   * HOW THIS ROW CAME TO EXIST, kept because the honesty of the register depends
   * on it. 'captured' was described at the moment of upload. 'derived' was
   * reconstructed by the backfill from a filename and a timestamp, which is a
   * guess — a records officer reviewing 400,000 documents needs to know which
   * ones are guesses, and an export needs to be able to say so. 'migrated' came
   * off a cutover manifest, where the council supplied it. 'edited' has been
   * corrected by a person and must never be overwritten by a re-derivation.
   */
  metadata_source  text NOT NULL DEFAULT 'captured',

  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (blob_table, blob_column, row_id),
  CONSTRAINT record_metadata_marking_chk CHECK (
    security_marking IN ('public','council','confidential','closed_session')),
  CONSTRAINT record_metadata_custodian_chk CHECK (custodian IN ('lgerp','edrms')),
  CONSTRAINT record_metadata_source_chk CHECK (
    metadata_source IN ('captured','derived','migrated','edited')),
  -- Custody cannot pass to the EDRMS without the number that proves it did. A
  -- pointer to nothing is how a council discovers at audit that a capture
  -- "succeeded" and nothing is there.
  CONSTRAINT record_metadata_custody_chk CHECK (
    custodian = 'lgerp' OR (edrms_record_number IS NOT NULL AND edrms_captured_at IS NOT NULL))
);

-- "Everything filed against property P100001" — the records officer's question,
-- and the one the export answers when it builds a human folder tree.
CREATE INDEX IF NOT EXISTS idx_record_metadata_container
    ON platform.record_metadata (register_code, external_container);
-- The work list: what has not been captured, oldest first.
CREATE INDEX IF NOT EXISTS idx_record_metadata_uncaptured
    ON platform.record_metadata (registered_at)
    WHERE custodian = 'lgerp';
-- "Which of these did we guess?" — what a records officer reviews before a
-- migration, and what the export reports a count of.
CREATE INDEX IF NOT EXISTS idx_record_metadata_derived
    ON platform.record_metadata (register_code)
    WHERE metadata_source = 'derived';

COMMENT ON TABLE platform.record_metadata IS
  'Records metadata for every stored file, keyed by the same (table, column, row) identity the encryption uses as its AAD. Captured for every council whether or not an EDRMS is configured, because it is the only part of EDRMS readiness that cannot be applied retrospectively.';
COMMENT ON COLUMN platform.record_metadata.custodian IS
  'Which system owns the disposal of this document. While ''lgerp'', the retention sweep applies. Once ''edrms'', LGERP holds at most a cache: the sweep skips it and an erasure request is reported rather than executed.';
COMMENT ON COLUMN platform.record_metadata.metadata_source IS
  'captured = described at upload; derived = reconstructed by the backfill and therefore a guess; migrated = supplied on a cutover manifest; edited = corrected by a person and never re-derived.';
COMMENT ON TABLE platform.record_class_map IS
  'Register + document type -> classification, disposal class and container. Configured once by the council''s records manager in their own thesaurus terms. A row with document_type NULL is the fallback for that register, so nothing is ever left unclassified by accident.';
