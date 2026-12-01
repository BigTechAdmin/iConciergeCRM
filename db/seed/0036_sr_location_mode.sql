-- =============================================================================
-- 0036_sr_location_mode.sql  —  sensible default location modes per request type.
--
-- Place-based requests require a location; a general enquiry needs none; the rest
-- keep the 'optional' default. Idempotent (only sets non-default values).
-- =============================================================================

UPDATE property.sr_request_type SET location_mode = 'required'
 WHERE code IN ('ABANDONED_VEH','ILLEGAL_PARK','POTHOLE','FOOTPATH','ILLEGAL_DUMP',
                'TREE_MAINT','TREE_ILLEGAL','PARK_MAINT','GRAFFITI','BUS_SHELTER',
                'CARPARK_MAINT','BIKEWAY','STORMWATER','WATER_POLL','MISSED_BIN','BIN_REPAIR');

UPDATE property.sr_request_type SET location_mode = 'none'
 WHERE code IN ('GENERAL_ENQ');
