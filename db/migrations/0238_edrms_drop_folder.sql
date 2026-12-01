-- =============================================================================
-- 0238_edrms_drop_folder.sql
--
-- THE HALF OF THE MARKET THAT ALREADY HAS AN EDRMS.
--
-- Everything built in the records work so far makes LGERP a defensible
-- recordkeeping system for a council WITHOUT an EDRMS: authorities, classes,
-- triggers, sentencing at capture, outcome re-sentencing, the file, holds, the
-- two-person disposal run. That is the smaller half. Most councils already run
-- Content Manager, Objective or TechnologyOne ECM, and for them the story up to
-- today has been 0213's export — a folder tree and an index.csv that somebody
-- loads BY HAND, once, on a Saturday.
--
-- A hand-run export is a migration. It is not an integration. What a council
-- with an EDRMS actually needs is that a document captured in LGERP on Tuesday
-- is a record in their EDRMS on Tuesday, sentenced, in the right container, and
-- that LGERP then STOPS BEHAVING AS THOUGH IT OWNED IT.
--
-- -----------------------------------------------------------------------------
-- WHY A FOLDER AND NOT AN API
-- -----------------------------------------------------------------------------
-- Every one of those products has an ingestion folder: a watched directory where
-- a document plus its metadata becomes a record. It is the one integration
-- surface all of them share, it needs no vendor SDK, no licence, no credential
-- and NO OUTBOUND NETWORK — which matters here more than anywhere else in the
-- product, because the install is offline by constraint and the API route would
-- mean a council's records system credential sitting in LGERP's database.
--
-- So LGERP writes. The council's existing ingestion — the thing their records
-- team already trusts and already monitors — reads. The record number comes back
-- in a return file, and custody transfers on the strength of it.
--
-- -----------------------------------------------------------------------------
-- THE SIX RULES THIS MIGRATION EXISTS TO MAKE STRUCTURAL
-- -----------------------------------------------------------------------------
-- 1. CUSTODY IS NEVER OPTIMISTIC. Writing a file into a folder proves nothing.
--    It proves it left; it does not prove it arrived, was accepted, or was
--    accepted as the record we described. `status = 'written'` therefore
--    transfers nothing. Custody moves only when a return line names our token
--    AND their record number — and 0214's `record_metadata_custody_chk` is the
--    backstop that refuses the transfer with no number even if this code is
--    wrong. Every path here goes through `platform.edrms_take_custody()` so
--    there is ONE place the transfer happens and it is transactional.
--
--    This matters because custody is not a label: once it is 'edrms', LGERP's
--    disposal run refuses to propose the record (0215/disposal-run.sql.ts:
--    category 'edrms'), and an erasure or GIPA action is REPORTED rather than
--    executed. A custody claimed on a file that never arrived would take a
--    council's document out of BOTH systems' disposal at once, and nothing would
--    ever say so.
--
-- 2. A HALF-WRITTEN FILE IS NEVER VISIBLE TO THE WATCHER. The council's
--    ingestion is a folder watcher and folder watchers fire on create, not on
--    close. So nothing is ever written directly into the outbox: bytes go to
--    `staging/`, are read back and checksummed, and are then RENAMED into
--    `outbox/` — an atomic operation within one filesystem. The document lands
--    first and the sidecar last, because the sidecar is what the ingestion is
--    told to trigger on. A truncated PDF ingested as a record is worse than no
--    record: it is a record that says it is the document and is not.
--
-- 3. A MARKING WITH NO MAPPING IS NOT DROPPED. A confidential legal advice, a
--    closed-session report and an ordinary works order are three different
--    things to an EDRMS's access control and one thing to a folder. If the
--    council has not said what their EDRMS calls `confidential`, the row WAITS
--    (`require_access_mapping`, default true) and says why. The alternative is a
--    legal advice arriving in the EDRMS with whatever the ingestion's default
--    access happens to be, which on most installs is "everyone".
--
-- 4. AN UNMATCHED RETURN LINE IS KEPT. A return file naming a token we have
--    never issued, or a checksum that is not what we wrote, or a rejection — all
--    of them are recorded as lines with an outcome, not skipped. The failure
--    this prevents is the one property.gov_records_capture's header already
--    describes: a council discovering at audit that eighteen months of
--    documents were never captured, because every error was swallowed by
--    something trying to be tidy.
--
-- 5. A TEST ENVIRONMENT CANNOT DROP INTO PRODUCTION'S FOLDER. 0237 stopped a
--    test environment reaching a resident, and blocked the network to do it.
--    This is the same danger through the filesystem, and worse in volume: a test
--    environment refreshed from production holds every document the council has,
--    and pointing it at the live ingestion folder would push the entire corpus
--    through the council's EDRMS a second time. The drop root therefore carries
--    a CLAIM FILE naming the environment and the database that owns it, and an
--    instance whose environment does not match the claim refuses the whole run.
--    It is checked on the folder rather than in configuration on purpose: the
--    way this actually happens is somebody copying the production environment
--    file to the test machine, which copies the configuration too.
--
-- 6. NOTHING HERE DELETES ANYTHING. Not a document, not a capture row, not a
--    return file. After custody passes, what LGERP still holds is a cache and
--    purging a cache is a deliberate, separate act with its own screen — it is
--    not a tidy-up this adapter performs on the way past. Destroyed is
--    destroyed, and this is the module with the most opportunities to forget it.
--
-- Additive and idempotent.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. THE CONNECTION
-- -----------------------------------------------------------------------------
/**
 * How this council's EDRMS is fed. One row, because a council has one records
 * system — and if it ever has two, that is a migration between them, not a
 * configuration with two destinations.
 *
 * WHAT IS NOT HERE: THE PATH.
 *
 * `root_id` names one of the folders declared in EDRMS_DROP_ROOTS in the
 * environment file, by the administrator who installed LGERP. It is not typed on
 * a screen, for the same reason RECORDS_EXPORT_ROOTS is not
 * (export-destination.ts, fence (a)): a path from a browser is arbitrary file
 * write, and this one is a writer that runs unattended on a schedule.
 */
CREATE TABLE IF NOT EXISTS platform.edrms_drop_config (
  id      int PRIMARY KEY DEFAULT 1,
  enabled boolean NOT NULL DEFAULT false,
  /** Which declared root — 'dst1'. Meaningless without the environment file,
   *  which is the point: the database alone cannot aim this at a folder. */
  root_id text,

  /**
   * Which ingestion this is being written for. It changes the SHAPE of what is
   * written — field names, the manifest dialect, whether a completion marker is
   * expected — and nothing else. Deliberately not a free-text "custom" with a
   * template language: a template evaluated by the process that decides where a
   * council's documents go is a scripting engine behind a configuration screen.
   */
  profile text NOT NULL DEFAULT 'generic',

  /** One metadata file beside each document, and/or one manifest per batch.
   *  Which one an ingestion reads is a property of the ingestion. */
  sidecar_format  text NOT NULL DEFAULT 'json',
  manifest_format text NOT NULL DEFAULT 'csv',
  /** A zero-byte `<token>.done` after both, for an ingestion that wants an
   *  explicit signal rather than trusting file order. */
  completion_marker boolean NOT NULL DEFAULT false,

  /** flat | by_register | by_container. A watcher usually wants flat; a human
   *  checking the folder over somebody's shoulder wants the other two. */
  folder_layout text NOT NULL DEFAULT 'flat',

  /** How many documents one pass writes. Bounded because a pass holds a batch
   *  row open and a council's corpus is six figures. */
  batch_size int NOT NULL DEFAULT 200,
  /** After this long with no return line, a written document is on the work
   *  list. This is the number that stops rule 4's failure being discovered at
   *  audit instead of a fortnight later. */
  stale_after_days int NOT NULL DEFAULT 14,

  /** RULE 3. False only where a council has decided, in writing, that their
   *  ingestion's default access is right for confidential material. */
  require_access_mapping boolean NOT NULL DEFAULT true,
  /** security_marking -> what their EDRMS calls that access. */
  access_control_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  /** register_code -> their record type, where the per-type mapping (0219's
   *  `edrms_record_type`) has not been set. A fallback, not a second answer:
   *  the document's own description wins where it has one. */
  record_type_map jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- ---- The way back ------------------------------------------------------
  return_enabled boolean NOT NULL DEFAULT true,
  /** The column names in THEIR return file. Every ingestion spells these
   *  differently and none of them will change for us. Matched case- and
   *  space-insensitively by the reader; held here so a council configures it
   *  once instead of a records officer renaming columns in Excel every morning. */
  return_token_column    text NOT NULL DEFAULT 'lgerp_token',
  return_number_column   text NOT NULL DEFAULT 'record_number',
  return_uri_column      text,
  return_checksum_column text,
  return_error_column    text,

  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT edrms_drop_config_singleton CHECK (id = 1),
  CONSTRAINT edrms_drop_profile_chk CHECK (profile IN ('generic','content_manager','objective','technologyone')),
  CONSTRAINT edrms_drop_sidecar_chk  CHECK (sidecar_format IN ('json','xml','none')),
  CONSTRAINT edrms_drop_manifest_chk CHECK (manifest_format IN ('csv','tsv_utf16','none')),
  CONSTRAINT edrms_drop_layout_chk   CHECK (folder_layout IN ('flat','by_register','by_container')),
  -- A document dropped with no metadata anywhere is a FILE, not a record, and an
  -- EDRMS that ingests it will invent the metadata from the filename. There is
  -- no configuration of this adapter that produces that.
  CONSTRAINT edrms_drop_has_metadata_chk CHECK (sidecar_format <> 'none' OR manifest_format <> 'none'),
  CONSTRAINT edrms_drop_batch_chk CHECK (batch_size BETWEEN 1 AND 2000),
  CONSTRAINT edrms_drop_stale_chk CHECK (stale_after_days BETWEEN 1 AND 365),
  -- Enabled with nowhere to write is a configuration that looks on and does
  -- nothing, which is how rule 4's eighteen months happen.
  CONSTRAINT edrms_drop_enabled_chk CHECK (NOT enabled OR (root_id IS NOT NULL AND btrim(root_id) <> '')),
  CONSTRAINT edrms_drop_return_chk CHECK (
    NOT return_enabled OR (btrim(return_token_column) <> '' AND btrim(return_number_column) <> ''))
);
INSERT INTO platform.edrms_drop_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 2. ONE PASS OF THE WRITER
-- -----------------------------------------------------------------------------
/**
 * A batch is what one pass wrote, and it is also the evidence that a pass
 * happened at all. `environment` and `root_real_path` are recorded on it because
 * rule 5's question — "which environment wrote into this folder" — has to be
 * answerable from the database as well as from the claim file on the disk, and
 * a claim file can be deleted by anyone with the folder open.
 *
 * `refused` is a first-class status, not an error. A pass that declines to run
 * because the claim file says production and this is test HAS a result, and that
 * result belongs on the same screen as the passes that wrote.
 */
CREATE TABLE IF NOT EXISTS platform.edrms_batch (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status         text NOT NULL DEFAULT 'running',
  environment    text NOT NULL,
  root_id        text,
  root_real_path text,
  started_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  started_by     uuid,
  /** Written, failed, and the bytes that actually landed — counted from files
   *  read back off the disk, not from rows we intended to write. */
  written  int NOT NULL DEFAULT 0,
  failed   int NOT NULL DEFAULT 0,
  skipped  int NOT NULL DEFAULT 0,
  bytes    bigint NOT NULL DEFAULT 0,
  manifest_path text,
  detail   text,
  CONSTRAINT edrms_batch_status_chk CHECK (status IN ('running','finished','refused','failed')),
  -- A pass that refused must say why. "Refused" with no sentence is an outage
  -- that looks like a configuration.
  CONSTRAINT edrms_batch_refused_chk CHECK (status <> 'refused' OR (detail IS NOT NULL AND btrim(detail) <> ''))
);
CREATE INDEX IF NOT EXISTS idx_edrms_batch_recent ON platform.edrms_batch (started_at DESC);

-- -----------------------------------------------------------------------------
-- 3. THE QUEUE
-- -----------------------------------------------------------------------------
/**
 * One row per document on its way to the EDRMS, from the moment it is described
 * to the moment its record number comes back.
 *
 * THE TOKEN. `capture_token` is OURS — generated here, shaped so it can never be
 * anything else, and carried in the filename, in the sidecar and in the manifest
 * so the return file can be matched even after an ingestion has renamed
 * everything. The CHECK below is the whole defence on the way back in: a return
 * line whose token does not match this pattern is refused before it reaches a
 * query, so `../../etc` and `%00` are a malformed line rather than an argument.
 *
 * WHY THE IDENTITY IS (table, column, row_id) AGAIN. It is the same triple the
 * encryption uses as its AAD and `platform.record_metadata` uses as its primary
 * key. A fourth spelling of "which document" would be a fourth chance for two
 * parts of this product to disagree about which one they meant.
 */
CREATE TABLE IF NOT EXISTS platform.edrms_capture (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_token text NOT NULL,

  blob_table  text NOT NULL,
  blob_column text NOT NULL,
  row_id      uuid NOT NULL,

  /** Copied from the description AT QUEUE TIME so the work list reads as
   *  sentences without joining four tables, and so a row whose document has
   *  since been re-described still says what was sent. */
  register_code      text,
  external_container text,
  title              text,
  security_marking   text,

  status        text NOT NULL DEFAULT 'pending',
  status_detail text,
  attempts      int NOT NULL DEFAULT 0,
  last_error    text,

  batch_id      uuid REFERENCES platform.edrms_batch(id) ON DELETE SET NULL,
  /** Relative to the drop root, never absolute: this is shown on a screen and
   *  exported in a CSV, and the internal layout of the council's file share is
   *  not the records officer's to hold. */
  document_path text,
  sidecar_path  text,
  checksum_sha256 text,
  byte_size     bigint,

  queued_at   timestamptz NOT NULL DEFAULT now(),
  written_at  timestamptz,
  returned_at timestamptz,

  edrms_record_number text,
  edrms_uri           text,

  /** A person putting a rejected or failed row back on the queue, and who. A
   *  requeue is a decision — the EDRMS said no once already. */
  requeued_by uuid,
  requeued_at timestamptz,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT edrms_capture_status_chk CHECK (
    status IN ('pending','written','captured','failed','rejected','skipped')),
  -- The shape of a token, asserted where it is stored rather than trusted to the
  -- code that makes them. No separator, no dot segment, no colon: a legal file
  -- name on Windows and not a path anywhere.
  CONSTRAINT edrms_capture_token_chk CHECK (capture_token ~ '^lg-[0-9a-f]{8}-[0-9a-f]{8}$'),
  -- RULE 1, AS A CONSTRAINT. 'captured' without their number is a custody claim
  -- with nothing behind it.
  CONSTRAINT edrms_capture_captured_chk CHECK (
    status <> 'captured'
    OR (edrms_record_number IS NOT NULL AND btrim(edrms_record_number) <> '' AND returned_at IS NOT NULL)),
  -- RULE 2's evidence. Anything that says it was written must be able to say
  -- what was written and prove it byte for byte.
  CONSTRAINT edrms_capture_written_chk CHECK (
    status NOT IN ('written','captured')
    OR (document_path IS NOT NULL AND checksum_sha256 IS NOT NULL AND written_at IS NOT NULL))
);

-- ONE OPEN CAPTURE PER DOCUMENT, and a partial index rather than a plain UNIQUE
-- so that a re-capture after a genuine capture is still possible. None of the
-- three columns is nullable, so this index does not meet the NULL-does-not-
-- collide-with-itself trap that has bitten this project repeatedly — but it is
-- worth saying out loud that that is WHY it is safe here and was not there.
CREATE UNIQUE INDEX IF NOT EXISTS uq_edrms_capture_open
    ON platform.edrms_capture (blob_table, blob_column, row_id) WHERE status <> 'captured';
CREATE UNIQUE INDEX IF NOT EXISTS uq_edrms_capture_token
    ON platform.edrms_capture (capture_token);
-- The writer's own query: what is waiting, oldest first.
CREATE INDEX IF NOT EXISTS idx_edrms_capture_work
    ON platform.edrms_capture (status, queued_at);
-- RULE 4's work list: written a fortnight ago and never heard of again.
CREATE INDEX IF NOT EXISTS idx_edrms_capture_stale
    ON platform.edrms_capture (written_at) WHERE status = 'written';
-- "What happened to THIS document" — asked from the Records tab of a record.
CREATE INDEX IF NOT EXISTS idx_edrms_capture_identity
    ON platform.edrms_capture (blob_table, blob_column, row_id);

-- -----------------------------------------------------------------------------
-- 4. WHAT CAME BACK
-- -----------------------------------------------------------------------------
/**
 * A return file, once. `sha256` is UNIQUE so that reading the same file twice —
 * which is what happens when an ingestion writes it again, or a records officer
 * copies it back to retry — does nothing the second time. Idempotence here is
 * not tidiness: the second read of a file that transferred custody correctly
 * the first time would otherwise re-open and re-answer decisions that are
 * already made.
 */
CREATE TABLE IF NOT EXISTS platform.edrms_return_file (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_name  text NOT NULL,
  sha256     text NOT NULL,
  byte_size  bigint,
  read_at    timestamptz NOT NULL DEFAULT now(),
  read_by    uuid,
  line_count int NOT NULL DEFAULT 0,
  matched    int NOT NULL DEFAULT 0,
  unmatched  int NOT NULL DEFAULT 0,
  /** Where it was moved to afterwards — `return/processed/…`. Moved rather than
   *  deleted, so a disagreement about what the EDRMS said can be settled by
   *  reading what the EDRMS actually sent. */
  moved_to   text,
  status     text NOT NULL DEFAULT 'read',
  detail     text,
  CONSTRAINT edrms_return_status_chk CHECK (status IN ('read','partly_read','unreadable','ignored'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_edrms_return_sha ON platform.edrms_return_file (sha256);
CREATE INDEX IF NOT EXISTS idx_edrms_return_recent ON platform.edrms_return_file (read_at DESC);

/**
 * RULE 4. Every line of every return file, with what became of it.
 *
 * `raw_line` is kept, truncated, because the line that did not match is the one
 * somebody has to look at — and "23 lines did not match" with nothing to show
 * is a support call that cannot be answered. `unknown_token` in particular is
 * almost always the interesting one: it means their ingestion is returning
 * something we never sent, which is either a second LGERP writing into the same
 * folder or a return file from somebody else's system entirely.
 */
CREATE TABLE IF NOT EXISTS platform.edrms_return_line (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_file_id uuid NOT NULL REFERENCES platform.edrms_return_file(id) ON DELETE CASCADE,
  line_no        int NOT NULL,
  capture_token  text,
  record_number  text,
  uri            text,
  checksum       text,
  error_text     text,
  outcome        text NOT NULL,
  detail         text,
  raw_line       text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT edrms_return_line_outcome_chk CHECK (outcome IN (
    'captured','unknown_token','already_captured','checksum_mismatch','rejected','malformed','not_written'))
);
CREATE INDEX IF NOT EXISTS idx_edrms_return_line_file ON platform.edrms_return_line (return_file_id, line_no);
CREATE INDEX IF NOT EXISTS idx_edrms_return_line_bad
    ON platform.edrms_return_line (created_at DESC) WHERE outcome <> 'captured';

-- -----------------------------------------------------------------------------
-- 5. THE TRANSFER — the one place custody moves
-- -----------------------------------------------------------------------------
/**
 * RULE 1, IMPLEMENTED ONCE.
 *
 * Two tables have to agree — the capture row and `platform.record_metadata` —
 * and they have to agree atomically, because the state in between is "LGERP
 * believes the EDRMS holds this and its own register does not know", which is
 * exactly the split-brain 0214's `custodian` column exists to prevent. Doing
 * this in application code would be two statements and a hope.
 *
 * It refuses rather than transfers when:
 *   • the token is unknown                        -> 'unknown_token'
 *   • the row was never written                   -> 'not_written'
 *   • the row is already captured                 -> 'already_captured'
 *   • a checksum was returned and does not match  -> 'checksum_mismatch'
 *
 * That last one is the one worth defending. A return line whose checksum is not
 * what we wrote means the bytes in the EDRMS are not the bytes we sent — a
 * conversion, a truncation, or the wrong file matched to our token. Pointing
 * LGERP's register at that record and standing back from the disposal would
 * leave the council with a retention decision attached to a document nobody has
 * verified. An unmatched line a person reads is a better outcome than a clean
 * transfer to the wrong record.
 *
 * Returns the outcome, which the caller writes onto the return line verbatim —
 * so what the screen shows and what the function decided cannot drift.
 */
CREATE OR REPLACE FUNCTION platform.edrms_take_custody(
  p_token    text,
  p_number   text,
  p_uri      text DEFAULT NULL,
  p_checksum text DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  cap platform.edrms_capture%ROWTYPE;
BEGIN
  IF p_token IS NULL OR p_token !~ '^lg-[0-9a-f]{8}-[0-9a-f]{8}$' THEN
    RETURN 'malformed';
  END IF;
  IF p_number IS NULL OR btrim(p_number) = '' THEN
    -- A return line with our token and no record number is not a capture. It is
    -- an acknowledgement, and an acknowledgement is not custody.
    RETURN 'malformed';
  END IF;

  SELECT * INTO cap FROM platform.edrms_capture WHERE capture_token = p_token FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_token'; END IF;
  IF cap.status = 'captured' THEN RETURN 'already_captured'; END IF;
  IF cap.status <> 'written' THEN RETURN 'not_written'; END IF;
  IF p_checksum IS NOT NULL AND btrim(p_checksum) <> ''
     AND lower(btrim(p_checksum)) <> lower(COALESCE(cap.checksum_sha256, '')) THEN
    RETURN 'checksum_mismatch';
  END IF;

  UPDATE platform.edrms_capture
     SET status = 'captured', edrms_record_number = btrim(p_number),
         edrms_uri = NULLIF(btrim(COALESCE(p_uri, '')), ''),
         returned_at = now(), status_detail = NULL, last_error = NULL, updated_at = now()
   WHERE id = cap.id;

  -- The register. `record_metadata_custody_chk` refuses this row if the number
  -- or the timestamp is missing, which is the backstop under the code above.
  UPDATE platform.record_metadata
     SET custodian = 'edrms',
         edrms_record_number = btrim(p_number),
         edrms_uri = COALESCE(NULLIF(btrim(COALESCE(p_uri, '')), ''), edrms_uri),
         edrms_captured_at = now(),
         updated_at = now()
   WHERE blob_table = cap.blob_table AND blob_column = cap.blob_column AND row_id = cap.row_id;

  IF NOT FOUND THEN
    -- The description was deleted between the write and the return. Custody
    -- cannot pass to a record nobody can describe: a destruction of it could
    -- never be evidenced, which is the same reason 'undescribed' is a refusal
    -- in the disposal run. Raising here rolls the capture row back too.
    RAISE EXCEPTION 'edrms_take_custody: no records description for %.% row % — custody cannot pass to a document the register cannot describe',
      cap.blob_table, cap.blob_column, cap.row_id;
  END IF;

  RETURN 'captured';
END
$$;

COMMENT ON FUNCTION platform.edrms_take_custody(text, text, text, text) IS
  'The ONLY place custody passes to an EDRMS. Moves the capture row and platform.record_metadata together or not at all, and refuses — returning why — on an unknown token, a row that was never written, one already captured, or a returned checksum that is not what LGERP wrote. Writing a file into a folder proves it left, not that it arrived: custody is never claimed on the strength of a successful write.';

-- -----------------------------------------------------------------------------
-- 6. NOTHING GETS QUEUED BY SOMEBODY REMEMBERING TO QUEUE IT
-- -----------------------------------------------------------------------------
/**
 * THE ENQUEUE IS A TRIGGER ON THE REGISTER, AND THAT IS THE DESIGN.
 *
 * The obvious implementation is a call in RecordMetadataService.capture(). It
 * would work today and it would rot in one specific way: the eleventh blob
 * column gets encrypted, relocated, checked, described, sentenced — and never
 * queued, because whoever added it did not know this call existed.
 * storage/attachment-columns.ts's header is three paragraphs about exactly that
 * failure repeating, and the answer there was one list. The answer here is that
 * a document is queued BY BEING DESCRIBED: if it is in record_metadata it is on
 * its way to the EDRMS, and there is no code path that can produce one without
 * the other because it is the same statement.
 *
 * It is also the transaction boundary a resident's upload needs. A queue insert
 * that failed separately would either fail the upload — for a background
 * integration the resident has no interest in — or be swallowed, which is rule
 * 4's eighteen months again.
 *
 * Deliberately INSERT-only. Re-describing a document (0234's re-derivation, a
 * records officer's correction) must not re-queue it; the description changed,
 * the document did not. Re-capture after a genuine change is a decision a person
 * makes, and `uq_edrms_capture_open` is what makes it safe to offer.
 *
 * Documents that arrive ALREADY in an EDRMS — a cutover manifest carrying a
 * record number — are skipped here rather than queued and then skipped later,
 * because a queue that fills with rows that were never going anywhere is a work
 * list nobody reads.
 */
CREATE OR REPLACE FUNCTION platform.edrms_enqueue_described() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cfg platform.edrms_drop_config%ROWTYPE;
BEGIN
  IF NEW.custodian <> 'lgerp' THEN RETURN NEW; END IF;
  SELECT * INTO cfg FROM platform.edrms_drop_config WHERE id = 1;
  IF NOT FOUND OR NOT cfg.enabled THEN RETURN NEW; END IF;

  INSERT INTO platform.edrms_capture
    (capture_token, blob_table, blob_column, row_id,
     register_code, external_container, title, security_marking)
  VALUES
    ('lg-' || encode(gen_random_bytes(4), 'hex') || '-' || encode(gen_random_bytes(4), 'hex'),
     NEW.blob_table, NEW.blob_column, NEW.row_id,
     NEW.register_code, NEW.external_container, NEW.title, NEW.security_marking)
  ON CONFLICT (blob_table, blob_column, row_id) WHERE status <> 'captured' DO NOTHING;

  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_edrms_enqueue ON platform.record_metadata;
CREATE TRIGGER trg_edrms_enqueue
  AFTER INSERT ON platform.record_metadata
  FOR EACH ROW EXECUTE FUNCTION platform.edrms_enqueue_described();

-- -----------------------------------------------------------------------------
-- 7. The counts every screen asks for
-- -----------------------------------------------------------------------------
/**
 * One query rather than six, and the definition of "stale" and "waiting" in ONE
 * place — the work list and the dashboard tile disagreeing about how many
 * documents are stuck is how a council stops believing either of them.
 */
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
  -- their EDRMS calls this marking.
  count(*) FILTER (WHERE c.status = 'pending' AND c.status_detail IS NOT NULL)::int AS held,
  max(c.written_at)  AS last_written_at,
  max(c.returned_at) AS last_returned_at
FROM platform.edrms_capture c;

COMMENT ON TABLE platform.edrms_drop_config IS
  'How this council''s existing EDRMS is fed: which declared drop root, which ingestion profile, what metadata is written beside each document, and how the return file names its columns. The PATH is not here — it is declared in EDRMS_DROP_ROOTS in the environment file, because a path from a browser aimed at an unattended writer is arbitrary file write.';
COMMENT ON TABLE platform.edrms_capture IS
  'One row per document on its way to the council''s EDRMS. ''written'' means the bytes and their metadata are in the outbox; it is NOT custody. Custody passes only through platform.edrms_take_custody(), on a return line that names both our token and their record number.';
COMMENT ON TABLE platform.edrms_return_line IS
  'Every line of every return file and what became of it, including the ones that matched nothing. A swallowed error here is how a council discovers at audit that eighteen months of documents were never captured.';
COMMENT ON COLUMN platform.edrms_capture.capture_token IS
  'LGERP''s own identifier for this capture, carried in the filename, the sidecar and the manifest so a return file can be matched after an ingestion has renamed everything. Shape enforced by CHECK: no separator, no dot segment, no colon — a return line whose token is not this shape is malformed before it reaches a query.';
