-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0052_permissible_income.sql — permissible-income inputs for the current year
-- so Special Schedule 1 reconciles. Idempotent.
-- =============================================================================

INSERT INTO property.permissible_income (financial_year_id, notional_prior, special_variation_pct, expiring_variation, valuation_adjustment, catch_up, notes)
SELECT fy.id, 8700, 0, 0, 0, 0, 'Prior-year permissible general income carried forward; rate peg applied via the rating year.'
FROM property.financial_year fy
WHERE fy.is_current
  AND NOT EXISTS (SELECT 1 FROM property.permissible_income pi WHERE pi.financial_year_id = fy.id);
-- @demo-end
