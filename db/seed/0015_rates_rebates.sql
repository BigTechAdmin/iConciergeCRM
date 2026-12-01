-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0015_rates_rebates.sql — seed the NSW pensioner concession and mark which
-- charges it applies to. Idempotent.
--
-- NSW: eligible pensioners receive a mandatory concession of 50% of the ordinary
-- rate + domestic waste management charge, capped at $250 per year. The state
-- government funds 55% of the concession and the council 45%.
-- =============================================================================

INSERT INTO property.rate_rebate (code, name, rebate_type, calc_basis, percent, max_amount, government_share_percent, jurisdiction, notes)
VALUES
  ('NSW_PENSIONER', 'NSW Pensioner Concession', 'pensioner', 'percentage', 50.00, 250.00, 55.00, 'NSW',
   'Mandatory NSW pensioner concession — 50% of ordinary rates + domestic waste, capped at $250/year; 55% state / 45% council funded.'),
  ('NSW_HARDSHIP', 'Hardship / Special Rebate', 'special', 'flat', NULL, NULL, 0.00, 'NSW',
   'Council-granted special rebate for hardship or other approved circumstances. Set the flat amount per grant.')
ON CONFLICT (code) DO NOTHING;

-- Give the hardship rebate a nominal default flat amount if it was just created.
UPDATE property.rate_rebate SET flat_amount = COALESCE(flat_amount, 100.00) WHERE code = 'NSW_HARDSHIP';

-- Mark ordinary rates + domestic waste as rebate-eligible across all configured
-- year × category rows; stormwater is not eligible for the pensioner concession.
UPDATE property.rate_config rc
   SET rebate_eligible = true
  FROM property.rate_charge ch
 WHERE rc.rate_charge_id = ch.id
   AND ch.code IN ('ORD_GEN', 'DWM');
-- @demo-end
