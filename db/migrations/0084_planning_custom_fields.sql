-- =============================================================================
-- 0084_planning_custom_fields.sql
-- Bring development applications into the metadata engine so they support
-- configurable CUSTOM FIELDS exactly like Property, Customer and Rate Assessment.
--   * custom_data jsonb holds the custom-field values (already have created_by/
--     updated_by from 0080),
--   * a da_application entity is registered so "Configure Fields" can target it,
--   * two example custom fields are seeded (an "Integrated development" flag and a
--     "Heritage item" text) — councils can edit or remove them.
-- =============================================================================

ALTER TABLE property.da_application
  ADD COLUMN IF NOT EXISTS custom_data jsonb NOT NULL DEFAULT '{}'::jsonb;

INSERT INTO meta.entity_definition (code, name, plural_name, schema_name, table_name, custom_data_column, is_custom)
VALUES ('da_application', 'Development Application', 'Development Applications', 'property', 'da_application', 'custom_data', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, is_custom, is_system, is_calculated,
     form_label, query_label, field_group, display_order, hint_text)
SELECT e.id, 'integrated_development', 'boolean', 'jsonb', true, false, false,
       'Integrated development', 'Integrated development', 'Additional Information', 100,
       'Requires approval/permit from another agency (integrated development under s4.46).'
FROM meta.entity_definition e WHERE e.code='da_application'
ON CONFLICT (entity_id, code) DO NOTHING;

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, is_custom, is_system, is_calculated,
     form_label, query_label, field_group, display_order, hint_text)
SELECT e.id, 'heritage_item', 'string', 'jsonb', true, false, false,
       'Heritage item / conservation area', 'Heritage item', 'Additional Information', 110,
       'Example custom field — edit or remove under Configure Fields.'
FROM meta.entity_definition e WHERE e.code='da_application'
ON CONFLICT (entity_id, code) DO NOTHING;
