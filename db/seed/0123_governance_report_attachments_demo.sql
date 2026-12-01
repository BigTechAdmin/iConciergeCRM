-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0123_governance_report_attachments_demo.sql: the documents two committee
-- reports are ABOUT, so that the attachment half of the councillor's pack has
-- something real to be demonstrated and tested against.
--
-- WHY THE WHOLE FILE IS FENCED. A council's own report attachments are its own
-- records. There is no reference half of this to keep outside the fence: a clean
-- install gets an empty attachment table and records this file as applied, which
-- is what stops demonstration files being back-filled into a live register later
-- (see the "SEED PROFILES" note in db/run.js).
--
-- ===================== WHAT EACH ROW IS FOR ==================================
--
-- Seed 0121 built exactly the two reports this needs, on MTG-00003, the PUBLISHED
-- meeting of the Works and Infrastructure Committee:
--
--   RPT-00009  Footpath renewal programme. The REPORT is public and its agenda
--              item is in property.v_public_agenda_item, and it carries a
--              NON-EMPTY confidential-only section (the tendered schedule of
--              rates). So this is the case that decides the design: an attachment
--              belongs to a report and not to a section, nothing in the data says
--              whether the concept plan IS the annexure's Attachment B, and
--              property.gov_report_attachments_are_public therefore answers false.
--              A member of the committee opens both files; a councillor who is
--              not a member gets the report, not the annexure, and one sentence
--              in place of the files.
--
--   RPT-00010  Tender T26-14. A confidential report on a confidential item, so
--              the whole thing is already outside a non-member's pack and the
--              attachment goes with it. This is the ordinary case and it is here
--              so that the demonstration has one of each.
--
-- THE THREE FILES, AND WHY THESE THREE:
--
--   a PDF        the real shape of the thing that was missing. A concept plan is
--                exactly what a councillor cannot read a report without, and it
--                is why "list the names" would not have been enough.
--   a TINY text  22 bytes, which is DELIBERATE. A file shorter than the 45-byte
--                encryption envelope header was a live bug in the download path
--                last round, and the fix lives in
--                AttachmentStorageService.openStored / openExternal. A seeded
--                22-byte file means every suite that walks these downloads walks
--                that case, rather than it being remembered by whoever writes the
--                next test.
--   a CSV        on the confidential report, because the closed-session
--                attachment in real life is a spreadsheet of prices.
--
-- storage='database' and the bytes inline, which is this product's default and
-- what a pilot install runs on (see the header of
-- apps/api/src/storage/attachment-storage.service.ts). A council that has set
-- ATTACHMENT_STORAGE reads these rows exactly the same way, because every row
-- records which store its bytes are in and reads follow the row rather than the
-- configuration.
--
-- checksum_sha256 is computed rather than typed, so the attachment consistency
-- check has something true to compare against.
--
-- Idempotent: guarded on "no gov_report attachment exists yet", and it stands down
-- quietly if seed 0121's committee reports are not there.
-- =============================================================================

DO $demo$
DECLARE
  v_plan   uuid;   -- RPT-00009, the public report with the confidential annexure
  v_tender uuid;   -- RPT-00010, the confidential tender evaluation
  v_pdf    bytea;
  v_note   bytea;
  v_csv    bytea;
BEGIN
  IF EXISTS (SELECT 1 FROM property.attachment WHERE entity_code = 'gov_report') THEN RETURN; END IF;
  SELECT id INTO v_plan   FROM property.gov_report WHERE reference = 'RPT-00009';
  SELECT id INTO v_tender FROM property.gov_report WHERE reference = 'RPT-00010';
  IF v_plan IS NULL OR v_tender IS NULL THEN RETURN; END IF;

  /* A minimal, genuinely valid single-page PDF. Written out rather than
     base64-blobbed so a reader can see that it is a document and not an opaque
     payload, and so the file a councillor opens really does open. */
  v_pdf := convert_to(
      E'%PDF-1.4\n'
   || E'1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n'
   || E'2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n'
   || E'3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >> endobj\n'
   || E'4 0 obj << /Length 118 >> stream\n'
   || E'BT /F1 14 Tf 60 780 Td (Rusden Street precinct - footpath renewal) Tj ET\n'
   || E'BT /F1 10 Tf 60 756 Td (Concept plan, sheet 1 of 1. Not to scale.) Tj ET\n'
   || E'endstream endobj\n'
   || E'5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n'
   || E'trailer << /Root 1 0 R >>\n'
   || E'%%EOF\n', 'UTF8');

  -- 22 bytes. See the note above: shorter than the encryption envelope header.
  v_note := convert_to('Survey pegs relocated.', 'UTF8');

  v_csv := convert_to(
      E'Item,Rate,Quantity,Amount\n'
   || E'Footpath renewal per square metre,214.00,1449,310086.00\n', 'UTF8');

  INSERT INTO property.attachment
    (entity_code, record_id, file_name, mime_type, byte_size, checksum_sha256, storage, content, document_date)
  VALUES
    ('gov_report', v_plan,
     'Rusden Street precinct - footpath renewal concept plan.pdf', 'application/pdf',
     octet_length(v_pdf), encode(digest(v_pdf, 'sha256'), 'hex'), 'database', v_pdf, CURRENT_DATE - 20),
    ('gov_report', v_plan,
     'Site note - survey pegs.txt', 'text/plain',
     octet_length(v_note), encode(digest(v_note, 'sha256'), 'hex'), 'database', v_note, CURRENT_DATE - 19),
    ('gov_report', v_tender,
     'T26-14 tender evaluation - schedule of rates.csv', 'text/csv',
     octet_length(v_csv), encode(digest(v_csv, 'sha256'), 'hex'), 'database', v_csv, CURRENT_DATE - 18);
END $demo$;
-- @demo-end
