/* =============================================================================
 * 0428 SCHEDULED REPORTS AS PDF (BR-22)
 *
 * A scheduled report could go as Excel or CSV. It can now also go as a PDF: a
 * paginated A4 table with the list's columns, the council's name, the date it
 * was run and the row count, for a recipient who reads it rather than works it.
 * ========================================================================== */
ALTER TABLE property.report_schedule DROP CONSTRAINT IF EXISTS report_schedule_format_check;
ALTER TABLE property.report_schedule ADD CONSTRAINT report_schedule_format_check CHECK (format IN ('xlsx','csv','pdf'));
