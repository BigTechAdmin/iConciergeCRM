-- =============================================================================
-- 0008_grid_base_filter.sql
--   * Grid views can carry a base filter (e.g. only show active properties),
--     so superseded/historical parents from subdivisions drop off the list.
--   * formatted_address is a writable field (not calculated) until server-side
--     address composition is implemented, so create/edit can set it.
-- =============================================================================

ALTER TABLE meta.grid_view
    ADD COLUMN IF NOT EXISTS base_filter jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Only show active properties on the default Property screen.
UPDATE meta.grid_view SET base_filter = '{"status":"active"}'::jsonb WHERE code = 'ALL_PROPERTIES';

-- formatted_address: writable, mandatory, not calculated (for now)
UPDATE meta.field_definition fd
   SET is_calculated = false, calculation_language = NULL, calculation_expression = NULL
  FROM meta.entity_definition e
 WHERE fd.entity_id = e.id AND e.code = 'property' AND fd.code = 'formatted_address';
