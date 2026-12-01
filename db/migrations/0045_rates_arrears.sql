-- =============================================================================
-- 0045_rates_arrears.sql  —  Arrears aging + correct s713/721 recovery.
--
-- Until now the balance only reflected the current year's charges plus the
-- ledger, so unpaid rates weren't carried across year rollovers and there was no
-- record of *when* a debt first became payable. This adds dated arrears:
--   * assessment_arrears — one row per assessment × origin year, holding the net
--     rates that were carried forward from that (now closed) year, with the
--     year's end date as the "became payable" anchor for aging.
-- The End-of-Year process now snapshots each assessment's unpaid current-year
-- rates into an arrears row, the balance includes arrears, and Section 721
-- (sale of land for overdue rates, LG Act) measures how long the *oldest unpaid*
-- rates have actually been outstanding — the legally correct test.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.assessment_arrears (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id             uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  origin_financial_year_id  uuid REFERENCES property.financial_year(id),
  origin_year_code          text,                       -- denormalised for display
  due_date                  date,                        -- when that year's rates became payable/were fully due (aging anchor)
  amount                    numeric NOT NULL DEFAULT 0,  -- net rates carried forward from that year (gross of later payments)
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_assessment_arrears UNIQUE (assessment_id, origin_financial_year_id)
);
CREATE INDEX IF NOT EXISTS idx_assessment_arrears_asmt ON property.assessment_arrears (assessment_id);
CREATE INDEX IF NOT EXISTS idx_assessment_arrears_due ON property.assessment_arrears (due_date);

CREATE TRIGGER trg_arrears_ts BEFORE INSERT OR UPDATE ON property.assessment_arrears FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

DROP TRIGGER IF EXISTS trg_audit_assessment_arrears ON property.assessment_arrears;
CREATE TRIGGER trg_audit_assessment_arrears AFTER INSERT OR UPDATE OR DELETE
  ON property.assessment_arrears FOR EACH ROW EXECUTE FUNCTION audit.log_change();
