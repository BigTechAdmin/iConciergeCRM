-- =============================================================================
-- 0019_rates_per_service.sql — make the Domestic Waste Management Charge a
-- per-service charge. With the default service count of 1 the amounts are
-- unchanged; councils can set a higher service count on multi-service
-- properties. Idempotent.
-- =============================================================================

UPDATE property.rate_charge SET calc_method = 'per_service'
 WHERE code = 'DWM' AND calc_method <> 'per_service';
