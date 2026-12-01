-- =============================================================================
-- 0073_gl_completeness.sql  —  GL completeness pass.
--
--  * Configurable GENERAL LEDGER COST CODE format — a council defines the
--    structure/mask of their GL account (cost) codes (segments, widths, types,
--    separator), maintained in Number Formats. New account codes can be
--    validated against it.
--  * Reverse-accrual support — a journal can carry the date its automatic
--    reversal was posted for (month-end accruals).
-- =============================================================================

-- --- Configurable code formats (masks) --------------------------------------
CREATE TABLE IF NOT EXISTS meta.code_format (
  code        citext PRIMARY KEY,           -- 'GL_COST_CODE'
  name        text NOT NULL,
  separator   text NOT NULL DEFAULT '-',    -- between segments ('' = none)
  segments    jsonb NOT NULL DEFAULT '[]',  -- [{name,width,kind:numeric|alpha|alnum}]
  enforce     boolean NOT NULL DEFAULT false, -- validate new codes against the format
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Default GL cost-code format (Fund-Function-Account e.g. 1-100-4400). Shipped
-- with enforce=false so existing free-text codes keep working until a council
-- chooses to turn enforcement on.
INSERT INTO meta.code_format (code, name, separator, segments, enforce, is_active) VALUES
  ('GL_COST_CODE', 'General Ledger Cost Code', '-',
   '[{"name":"Fund","width":1,"kind":"numeric"},{"name":"Function","width":3,"kind":"numeric"},{"name":"Account","width":4,"kind":"numeric"}]'::jsonb,
   false, true)
ON CONFLICT (code) DO NOTHING;

DROP TRIGGER IF EXISTS trg_code_format_ts ON meta.code_format;
CREATE TRIGGER trg_code_format_ts BEFORE INSERT OR UPDATE ON meta.code_format
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- --- Reverse accrual: record the reversal's posting date on the accrual ------
ALTER TABLE property.gl_journal
  ADD COLUMN IF NOT EXISTS auto_reverse_date date;
