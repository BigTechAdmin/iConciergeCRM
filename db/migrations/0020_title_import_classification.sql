-- =============================================================================
-- 0020_title_import_classification.sql
-- Allow the Generic Title Particulars (CSV) import to carry a zoning
-- classification, so imported parcels aren't left with an empty classification.
-- Adds a "classification" source column mapped to the property's classification.
-- =============================================================================
INSERT INTO imports.field_mapping (source_format_id, source_field, target_entity, target_field, target_is_custom)
SELECT sf.id, 'classification', 'property', 'classification', false
  FROM imports.source_format sf
 WHERE sf.code = 'GENERIC_TITLE_CSV'
ON CONFLICT (source_format_id, source_field, target_entity, target_field) DO NOTHING;
