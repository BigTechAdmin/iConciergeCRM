-- =============================================================================
-- 0103_notice_details.sql
--
-- Details a NSW rates notice must show that weren't yet modelled:
--   * financial_year.valuation_base_date — the Valuer General base date of the
--     land values used for the year (printed as "BASE DATE dd/mm/yy" on the notice).
-- Council contact/ABN and payment-option config live in platform.council.settings
-- (JSONB), so no column is needed for those. Idempotent.
-- =============================================================================

ALTER TABLE property.financial_year
  ADD COLUMN IF NOT EXISTS valuation_base_date date;
