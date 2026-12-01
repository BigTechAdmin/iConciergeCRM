-- =============================================================================
-- SEED 0005_streets_suburbs.sql
-- Registers the Suburb entity and the Streets/Suburbs grid views + fields so the
-- generic grid engine renders those registers. Runs on fresh AND existing DBs
-- (new seed file). Street display columns come from migration 0015.
-- =============================================================================

INSERT INTO meta.entity_definition (code, name, plural_name, schema_name, table_name) VALUES
    ('suburb', 'Suburb', 'Suburbs', 'property', 'suburb')
ON CONFLICT (code) DO NOTHING;

-- ---- Street fields ---------------------------------------------------------
INSERT INTO meta.field_definition (entity_id, code, data_type_code, storage_kind, storage_column, is_custom, is_system, form_label, query_label, is_readonly, display_order)
SELECT e.id, v.code, 'string', 'column', v.col, false, true, v.form, v.query, v.ro, v.ord
FROM meta.entity_definition e
JOIN (VALUES
   ('name','name','Street Name','Street Name', false, 10),
   ('street_type_name','street_type_name','Street Type','Street Type', true, 20),
   ('suburb_name','suburb_name','Suburb','Suburb', true, 30),
   ('postcode','postcode','Post Code','Post Code', true, 40),
   ('full_name','full_name','Full Street Name','Full Street Name', true, 50)
) AS v(code, col, form, query, ro, ord) ON true
WHERE e.code='street'
ON CONFLICT (entity_id, code) DO NOTHING;

-- ---- Suburb fields ---------------------------------------------------------
INSERT INTO meta.field_definition (entity_id, code, data_type_code, storage_kind, storage_column, is_custom, is_system, form_label, query_label, is_mandatory, display_order)
SELECT e.id, v.code, 'string', 'column', v.col, false, true, v.form, v.query, v.req, v.ord
FROM meta.entity_definition e
JOIN (VALUES
   ('name','name','Suburb Name','Suburb', true, 10),
   ('postcode','postcode','Post Code','Post Code', true, 20),
   ('state','state','State','State', true, 30)
) AS v(code, col, form, query, req, ord) ON true
WHERE e.code='suburb'
ON CONFLICT (entity_id, code) DO NOTHING;

-- ---- Grid views ------------------------------------------------------------
INSERT INTO meta.grid_view (entity_id, code, name, is_default, page_size, base_filter, row_actions)
SELECT e.id, 'STREETS', 'Streets', false, 20, '{"is_active":true}'::jsonb,
       '[{"code":"edit","label":"Edit Street","icon":"pencil"},{"code":"view","label":"View","icon":"eye"}]'::jsonb
FROM meta.entity_definition e WHERE e.code='street'
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.grid_view (entity_id, code, name, is_default, page_size, base_filter, row_actions)
SELECT e.id, 'SUBURBS', 'Suburbs', false, 20, '{"is_active":true}'::jsonb,
       '[{"code":"edit","label":"Edit Suburb","icon":"pencil"},{"code":"view","label":"View","icon":"eye"}]'::jsonb
FROM meta.entity_definition e WHERE e.code='suburb'
ON CONFLICT (code) DO NOTHING;

-- ---- Grid columns ----------------------------------------------------------
INSERT INTO meta.grid_column (grid_view_id, field_id, display_order, is_filterable, is_sortable, filter_operator)
SELECT gv.id, fd.id, c.ord, true, true, 'contains'
FROM meta.grid_view gv
JOIN meta.entity_definition e ON e.id=gv.entity_id AND e.code='street'
JOIN (VALUES ('name',10),('street_type_name',20),('suburb_name',30),('postcode',40),('full_name',50)) AS c(code,ord) ON true
JOIN meta.field_definition fd ON fd.entity_id=e.id AND fd.code=c.code
WHERE gv.code='STREETS'
ON CONFLICT (grid_view_id, field_id) DO NOTHING;

INSERT INTO meta.grid_column (grid_view_id, field_id, display_order, is_filterable, is_sortable, filter_operator)
SELECT gv.id, fd.id, c.ord, true, true, 'contains'
FROM meta.grid_view gv
JOIN meta.entity_definition e ON e.id=gv.entity_id AND e.code='suburb'
JOIN (VALUES ('name',10),('postcode',20),('state',30)) AS c(code,ord) ON true
JOIN meta.field_definition fd ON fd.entity_id=e.id AND fd.code=c.code
WHERE gv.code='SUBURBS'
ON CONFLICT (grid_view_id, field_id) DO NOTHING;
