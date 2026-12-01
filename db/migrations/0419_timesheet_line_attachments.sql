/* =============================================================================
 * 0419 ATTACHMENTS ON A TIMESHEET LINE (WF-C9)
 *
 * A file could be attached to a timesheet as a whole (a medical certificate).
 * A docket, a call-out note or a photo belongs to the line it supports: the
 * call-out at 2am on Thursday, not the week. The file is still the timesheet's
 * document (same store, same records classification, same download); this says
 * which line it is for.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.timesheet_entry_document (
  entry_id     uuid NOT NULL REFERENCES property.timesheet_entry(id) ON DELETE CASCADE,
  document_id  uuid NOT NULL REFERENCES property.hr_document(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entry_id, document_id)
);
