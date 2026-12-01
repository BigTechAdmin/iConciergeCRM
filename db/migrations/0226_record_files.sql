-- =============================================================================
-- 0226_record_files.sql
--
-- THE FILE. The container a council loses when it has no EDRMS, and the thing
-- this product has been describing documents for without ever assembling.
--
-- WHAT WAS MISSING, STATED PLAINLY
-- -----------------------------------------------------------------------------
-- A development application is the most document-heavy record a council keeps:
-- the lodged plans, the owner's consent, referral responses from six agencies,
-- neighbour submissions, notification letters, inspection reports, the
-- determination, the stamped plans. In records terms the DA is a FILE and every
-- one of those is a record ON that file.
--
-- Before this migration a DA could not hold a single document. There was no
-- Documents tab on the planning screen and nothing wired to `property.attachment`
-- — the generic plumbing existed and was used by service requests, rates and the
-- knowledge base, and was simply never connected to planning. 0225 gave the DA a
-- Records tab that correctly reported what it WOULD be sentenced as, against
-- nothing at all.
--
-- THE HARDER HALF: A DOCUMENT ON A SUB-OBJECT IS STILL ON THE FILE
-- -----------------------------------------------------------------------------
-- Fixing the missing tab alone would produce a worse bug than the absence: a
-- Documents tab showing only what was attached to the application ROW, while the
-- referral response sat on `da_referral`, the submission on `da_submission` and
-- the inspection report on `da_inspection`. An officer would open the file, see
-- four documents, and believe that was the file. That is how a council answers a
-- subpoena incompletely and does not know it.
--
-- So containment is modelled, not assumed:
--
--     a document is on the file of the record it is attached to,
--     OR of that record's PARENT, walked up to the top.
--
-- `records.file_parent` holds one row per sub-object kind — which table it is,
-- which column points at its parent, and what register that parent is. It is
-- data rather than a hand-written UNION so that `records.file_of()` cannot
-- silently omit a branch, and so the completeness test can assert that every
-- table capable of owning an attachment either IS a file or resolves to one.
-- Same discipline as storage/attachment-columns.ts, for the same reason: a list
-- kept in two places is a list that will disagree, and the disagreement here is
-- an incomplete file.
--
-- WHY CORRESPONDENCE BECOMES A DOCUMENT
-- -----------------------------------------------------------------------------
-- `notifyParties` wrote a `property.communication` row — a subject and a body as
-- text — and nothing else. Neighbour notification is the part of a development
-- application most likely to be tested, and a council that cannot produce WHAT
-- IT SENT has no answer. `communication.attachment_id` links the timeline entry
-- to the document that was actually generated, so the file carries the letter
-- and the timeline still reads as a timeline.
--
-- Additive and idempotent.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS records;

-- --- 1. What is a sub-object, and what is it part of -------------------------
/**
 * One row per kind of record that belongs to a bigger one.
 *
 * `child_entity` is the entity_code a document is attached UNDER (the value in
 * property.attachment.entity_code); `child_table` is where that record lives;
 * `parent_id_col` is the column on it that names its parent; `parent_entity` is
 * what the parent is.
 *
 * Deliberately a table rather than a CASE in a function: the completeness check
 * has to be able to ASK what is covered, and a function body cannot be queried.
 * Seeded from the registry in code, so adding a sub-object is one entry rather
 * than an edit to a UNION nobody remembers exists.
 */
CREATE TABLE IF NOT EXISTS records.file_parent (
  child_entity  text PRIMARY KEY,
  child_table   text NOT NULL,
  parent_id_col text NOT NULL,
  parent_entity text NOT NULL,
  label         text NOT NULL,
  /** How this part is described on the file — "Referral response", "Submission".
   *  What an officer reads in the "raised on" column. */
  part_label    text NOT NULL,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- A sub-object that is its own parent is a loop that would hang the walk.
  CONSTRAINT file_parent_not_self_chk CHECK (child_entity <> parent_entity)
);

-- --- 2. Walking a record up to its file --------------------------------------
/**
 * Given whatever a document is attached to, return the FILE it belongs on.
 *
 * Bounded to eight hops. A cycle in `file_parent` would otherwise loop for ever
 * inside a query that an officer triggered by opening a screen, and the CHECK
 * above only catches the one-step case. Eight is far past any real containment
 * depth (application -> referral is one), so hitting the bound means the
 * registry is wrong and the answer stops rather than spins.
 */
CREATE OR REPLACE FUNCTION records.file_of(p_entity text, p_record_id uuid)
RETURNS TABLE (file_entity text, file_record_id uuid, hops int)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  cur_entity text := disposal.normalise_register(p_entity);
  cur_id     uuid := p_record_id;
  fp         records.file_parent%ROWTYPE;
  nxt        uuid;
  n          int := 0;
BEGIN
  LOOP
    SELECT * INTO fp FROM records.file_parent
     WHERE child_entity = cur_entity AND is_active;
    EXIT WHEN NOT FOUND OR n >= 8;
    EXECUTE format('SELECT %I FROM %s WHERE id = $1', fp.parent_id_col, fp.child_table)
       INTO nxt USING cur_id;
    -- A sub-object whose parent link is empty is orphaned. It is still a record
    -- and must still be findable, so it stays its own file rather than
    -- disappearing from every view.
    EXIT WHEN nxt IS NULL;
    cur_entity := fp.parent_entity;
    cur_id := nxt;
    n := n + 1;
  END LOOP;
  file_entity := cur_entity; file_record_id := cur_id; hops := n;
  RETURN NEXT;
END
$$;

-- --- 3. The letter that was actually sent ------------------------------------
/**
 * Links a timeline entry to the document generated for it.
 *
 * Nullable, and stays NULL for the correspondence that is genuinely only a note
 * ("rang the applicant"). What matters is that where a letter WAS produced, the
 * timeline and the file point at the same object rather than at two accounts of
 * it that can drift.
 */
ALTER TABLE property.communication
  ADD COLUMN IF NOT EXISTS attachment_id uuid REFERENCES property.attachment(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_communication_attachment
    ON property.communication (attachment_id) WHERE attachment_id IS NOT NULL;

-- --- 4. Finding a document on a file quickly ---------------------------------
-- The file view's own query: everything attached to this record or to anything
-- under it. The walk is per-row, so the index that matters is the one that finds
-- the candidate attachments in the first place.
CREATE INDEX IF NOT EXISTS idx_attachment_entity_record
    ON property.attachment (entity_code, record_id);

COMMENT ON TABLE records.file_parent IS
  'One row per kind of sub-object, saying what it is part of. Drives records.file_of(), which is how a document attached to a referral, a submission or an inspection appears on the development application it actually belongs to. A table rather than a CASE so the completeness test can ask what is covered — an omitted branch is an incomplete file, and an incomplete file is how a council answers a subpoena wrongly without knowing.';
COMMENT ON COLUMN property.communication.attachment_id IS
  'The document generated for this correspondence — the letter as sent. NULL for a note that produced no document. Neighbour notification is the part of a DA most likely to be tested, and a timeline row with no document cannot show what was sent.';
