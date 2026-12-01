-- =============================================================================
-- 0042_rates_capping.sql  —  Rates Tier-1 #4: rate-peg capping.
--
-- NSW rates are "pegged": IPART sets a maximum percentage that rates may rise
-- each year. This applies that peg at levy time by capping a cap-eligible
-- charge's increase over the same charge in the prior year.
--   * rate_config.cap_eligible — whether this charge is subject to the peg
--                                (typically the ordinary/general rate).
--   * assessment_charge.capped / uncapped_amount — records when a charge was
--                                capped and what it would have been, for
--                                transparency and audit.
-- The cap percentage is the financial year's rate_peg_percent.
-- =============================================================================

ALTER TABLE property.rate_config
  ADD COLUMN IF NOT EXISTS cap_eligible boolean NOT NULL DEFAULT false;

ALTER TABLE property.assessment_charge
  ADD COLUMN IF NOT EXISTS capped          boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS uncapped_amount numeric;   -- the pre-cap amount when capped
