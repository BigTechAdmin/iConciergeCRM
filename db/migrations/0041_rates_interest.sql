-- =============================================================================
-- 0041_rates_interest.sql  —  Rates Tier-1 #3: overdue interest.
--
-- NSW councils charge interest on overdue rates at a maximum rate set by the
-- Minister each year, calculated daily on a simple basis. This adds:
--   * rates_settings          — council-wide interest settings (singleton):
--                               calculation method, minimum balance, grace days,
--                               and a default annual interest rate.
--   * financial_year.interest_rate_percent — the overdue interest rate for the
--                               year (overrides the default; NSW sets it yearly).
--   * rate_assessment.interest_accrued_to  — the date interest has been accrued
--                               up to, so periodic runs don't double-charge.
-- Interest is posted to the existing ledger as an 'interest' transaction.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.rates_settings (
  id                    int PRIMARY KEY DEFAULT 1,
  interest_method       text NOT NULL DEFAULT 'daily',   -- daily | monthly
  interest_min_balance  numeric NOT NULL DEFAULT 1,       -- don't accrue below this
  interest_grace_days   int NOT NULL DEFAULT 0,           -- grace after due date before interest starts
  default_interest_rate numeric NOT NULL DEFAULT 10.5,    -- annual %, used when a year has none set
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rates_settings_singleton CHECK (id = 1),
  CONSTRAINT rates_settings_method_chk CHECK (interest_method IN ('daily','monthly'))
);

ALTER TABLE property.financial_year
  ADD COLUMN IF NOT EXISTS interest_rate_percent numeric;   -- annual overdue interest % for the year

ALTER TABLE property.rate_assessment
  ADD COLUMN IF NOT EXISTS interest_accrued_to date;        -- interest accrued up to this date

CREATE TRIGGER trg_ratesettings_ts BEFORE INSERT OR UPDATE ON property.rates_settings FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
