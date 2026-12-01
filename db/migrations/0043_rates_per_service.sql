-- =============================================================================
-- 0043_rates_per_service.sql  —  Rates Tier-1 #5: per-service annual charges.
--
-- NSW annual charges such as the Domestic Waste Management Charge are levied per
-- service (e.g. per bin/service), so a property with two services pays twice the
-- per-service amount. This adds a 'per_service' calculation method:
--     charge = per-service amount (rate_config.fixed_amount) × number of services
--   * rate_charge.calc_method gains 'per_service'.
--   * rate_assessment.service_count — the number of services on the assessment.
--   * assessment_charge.service_count — the count used when the charge was raised.
-- =============================================================================

ALTER TABLE property.rate_charge DROP CONSTRAINT IF EXISTS rate_charge_method_chk;
ALTER TABLE property.rate_charge
  ADD CONSTRAINT rate_charge_method_chk CHECK (calc_method IN ('ad_valorem','base','minimum','fixed','per_area','per_service','tiered'));

ALTER TABLE property.rate_assessment
  ADD COLUMN IF NOT EXISTS service_count int NOT NULL DEFAULT 1;

ALTER TABLE property.assessment_charge
  ADD COLUMN IF NOT EXISTS service_count int;   -- the count used for a per-service charge
