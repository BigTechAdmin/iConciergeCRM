-- =============================================================================
-- 0036_rate_assessment_custom_fields.sql
-- Bring rate assessments into the metadata engine so they support configurable
-- CUSTOM FIELDS (including calculated fields) exactly like Property and Customer.
--   * custom_data jsonb holds the custom field values,
--   * created_by/updated_by let the shared EntityWriter stamp the actor,
--   * a rate_assessment entity is registered so Configure Fields works,
--   * one example CALCULATED field is seeded to prove calc works out of the box
--     (annual interest estimate = balance × 9%) — councils can edit/remove it.
-- =============================================================================

ALTER TABLE property.rate_assessment
  ADD COLUMN IF NOT EXISTS custom_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS created_by  uuid,
  ADD COLUMN IF NOT EXISTS updated_by  uuid;

-- Register the entity (schema/table/custom_data column) so the field engine and
-- Configure Fields can target it.
INSERT INTO meta.entity_definition (code, name, plural_name, schema_name, table_name, custom_data_column, is_custom)
VALUES ('rate_assessment', 'Rate Assessment', 'Rate Assessments', 'property', 'rate_assessment', 'custom_data', false)
ON CONFLICT (code) DO NOTHING;

-- Example CALCULATED custom field (interest estimate on the current balance).
-- References the row's `balance` column; recomputed on every save like any calc.
INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, is_custom, is_system, is_calculated,
     calculation_expression, form_label, query_label, field_group, display_order,
     format_pattern, hint_text)
SELECT e.id, 'annual_interest_est', 'money', 'jsonb', true, false, true,
       'balance * 0.09', 'Annual Interest (est. @ 9%)', 'Interest (est.)', 'Additional Information', 100,
       '$#,##0.00', 'Example calculated field — 9% of the current balance. Edit or remove under Configure Fields.'
FROM meta.entity_definition e WHERE e.code='rate_assessment'
ON CONFLICT (entity_id, code) DO NOTHING;
