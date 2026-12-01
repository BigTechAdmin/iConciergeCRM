-- =============================================================================
-- 0017_bin_day_not_mandatory.sql
-- Fix: "Bin Collection Day" was seeded as a MANDATORY field, so creating a
-- property (via the form OR the import wizard) failed with "Bin Collection Day
-- is required" unless a bin day was supplied. Bin day is optional operational
-- data, not required to register a property — make it optional. (Address stays
-- mandatory.)
-- =============================================================================
UPDATE meta.field_definition fd
   SET is_mandatory = false
  FROM meta.entity_definition e
 WHERE fd.entity_id = e.id AND e.code = 'property' AND fd.code = 'bin_collection_day';
