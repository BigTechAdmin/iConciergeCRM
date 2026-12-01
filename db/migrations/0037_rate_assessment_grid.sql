-- =============================================================================
-- 0037_rate_assessment_grid.sql
-- Give the Rate Assessments register a metadata-driven grid view so the standard
-- Columns manager works (show/hide/reorder columns), exactly like the Property
-- and Customer grids — and so any custom field can be added as a column too.
--
-- The register shows some JOINED values (property address, ratepayer name, rating
-- category name) that aren't native columns of rate_assessment; these are
-- registered as `virtual` display fields (the writer ignores them). The real
-- columns (status, balance, rateable value, effective date, assessment number)
-- are registered as column-backed fields. None are custom, so none appear in the
-- assessment form's custom-field section.
-- =============================================================================

-- Display fields for the grid (idempotent)
INSERT INTO meta.field_definition
  (entity_id, code, data_type_code, storage_kind, storage_column, is_custom, is_system, is_readonly, is_visible, form_label, query_label, field_group, display_order)
SELECT e.id, v.code, v.dtype, v.kind, v.col, false, true, v.ro, true, v.label, v.label, 'Assessment', v.ord
FROM meta.entity_definition e
JOIN (VALUES
  ('assessment_number', 'string', 'column',  'assessment_number', true,  'Assessment #',    10),
  ('address',           'string', 'virtual', NULL,                true,  'Property',         20),
  ('category',          'string', 'virtual', NULL,                true,  'Category',         30),
  ('ratepayer',         'string', 'virtual', NULL,                true,  'Ratepayer',        40),
  ('status',            'string', 'column',  'status',            false, 'Status',           50),
  ('balance',           'money',  'column',  'balance',           true,  'Current balance',  60),
  ('rateable_value',    'money',  'column',  'rateable_value',    false, 'Rateable value',   70),
  ('effective_date',    'date',   'column',  'effective_date',    false, 'Effective date',   80)
) AS v(code, dtype, kind, col, ro, label, ord) ON true
WHERE e.code = 'rate_assessment'
  AND NOT EXISTS (SELECT 1 FROM meta.field_definition fd WHERE fd.entity_id = e.id AND fd.code = v.code);

-- Grid view for the register
INSERT INTO meta.grid_view (entity_id, code, name, is_default, page_size)
SELECT e.id, 'ALL_ASSESSMENTS', 'Rate Assessments', true, 25
FROM meta.entity_definition e WHERE e.code = 'rate_assessment'
ON CONFLICT (code) DO NOTHING;

-- Default columns shown on the register
INSERT INTO meta.grid_column (grid_view_id, field_id, display_order, is_filterable, is_sortable, filter_operator)
SELECT gv.id, fd.id, v.ord, true, true, v.op
FROM meta.grid_view gv
JOIN meta.entity_definition e ON e.id = gv.entity_id AND e.code = 'rate_assessment'
JOIN (VALUES
  ('assessment_number', 10, 'contains'),
  ('address',           20, 'contains'),
  ('category',          30, 'contains'),
  ('ratepayer',         40, 'contains'),
  ('status',            50, 'equals'),
  ('balance',           60, 'gte')
) AS v(code, ord, op) ON true
JOIN meta.field_definition fd ON fd.entity_id = e.id AND fd.code = v.code
WHERE gv.code = 'ALL_ASSESSMENTS'
  AND NOT EXISTS (SELECT 1 FROM meta.grid_column gc WHERE gc.grid_view_id = gv.id AND gc.field_id = fd.id);
