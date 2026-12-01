-- =============================================================================
-- 0028_grid_permissions.sql  —  map entities to their permission module.
--
-- Runs after all entity definitions are seeded. Sets the module that governs
-- grid access for each entity; everything not named here keeps the migration
-- default of 'property' (a view permission every role holds). This is what the
-- grid endpoint checks: reading a view requires `<permission_module>.view`.
--
-- Idempotent — keyed by entity code.
-- =============================================================================

UPDATE meta.entity_definition SET permission_module = 'customers' WHERE code IN ('customer');
UPDATE meta.entity_definition SET permission_module = 'rates'     WHERE code IN ('rate_assessment');
-- property, street, suburb, parcel, and any other entities remain 'property'.
