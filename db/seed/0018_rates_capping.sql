-- =============================================================================
-- 0018_rates_capping.sql — mark the ordinary (general) rate as cap-eligible, so
-- the rate peg applies to it. Waste/stormwater annual charges are not pegged.
-- Idempotent.
-- =============================================================================

UPDATE property.rate_config rc
   SET cap_eligible = true
  FROM property.rate_charge ch
 WHERE rc.rate_charge_id = ch.id
   AND ch.code = 'ORD_GEN';
