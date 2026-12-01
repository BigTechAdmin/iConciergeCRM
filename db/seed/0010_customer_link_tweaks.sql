-- =============================================================================
-- 0010_customer_link_tweaks.sql
-- - Mobile is optional (email stays the required contact) so businesses and
--   imported records can be edited/saved without a mobile number.
-- - Remove "Merge duplicate…" from the customer cog menu; merging now lives in
--   the left-hand Customers menu.
-- Idempotent: safe to re-run.
-- =============================================================================

UPDATE meta.field_definition
   SET is_mandatory = false
 WHERE code = 'mobile'
   AND entity_id = (SELECT id FROM meta.entity_definition WHERE code = 'customer');

UPDATE meta.grid_view
   SET row_actions = COALESCE(
         (SELECT jsonb_agg(elem) FROM jsonb_array_elements(row_actions) elem WHERE elem->>'code' <> 'merge'),
         '[]'::jsonb)
 WHERE code = 'ALL_CUSTOMERS';
