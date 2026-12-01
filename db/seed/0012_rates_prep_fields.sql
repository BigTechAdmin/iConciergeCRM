-- =============================================================================
-- 0012_rates_prep_fields.sql
-- Fills the small Property Register gaps identified against the Rates
-- requirements catalogue: property description, valuation number, GIS reference,
-- effective date (all metadata / jsonb fields), plus two lookup values
-- (Retirement Village land classification, Incorporated Association company type).
-- =============================================================================

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, storage_column, lookup_set_id, is_custom, is_system,
     form_label, query_label, field_group, is_mandatory, is_readonly, is_calculated, display_order,
     auto_increment, sequence_id, empty_text, hint_text)
SELECT e.id, v.code, v.dtype, 'jsonb', NULL, NULL,
       true, true, v.flabel, v.qlabel, v.grp, false, false, false, v.ord,
       false, NULL, v.empty, v.hint
FROM meta.entity_definition e
CROSS JOIN (VALUES
    ('property_description', 'html'::text,   'Property Description'::text, 'Description'::text,   'Identification'::text, 12,  NULL::text, 'Free-text description of the property.'::text),
    ('valuation_number',     'string',        'Valuation Number',           'Valuation No.',       'Rating',               34,  NULL,        'Valuer-General / valuation reference number.'),
    ('gis_reference',        'string',        'GIS Reference',              'GIS Ref',             'Location',             118, NULL,        'Reference/key used in the council GIS.'),
    ('effective_date',       'date',          'Effective Date',             'Effective',           'Identification',       14,  NULL,        'Date this property record takes effect.')
) AS v(code, dtype, flabel, qlabel, grp, ord, empty, hint)
WHERE e.code = 'property'
ON CONFLICT (entity_id, code) DO NOTHING;

-- Retirement Village as a land classification.
INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, 'RETIREMENT', 'Retirement Village', 100 FROM meta.lookup_set ls
WHERE ls.code='LAND_CLASSIFICATION'
  AND NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code='RETIREMENT');

-- Incorporated Association as a company category (owner type).
INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, 'INC_ASSOC', 'Incorporated Association', 75 FROM meta.lookup_set ls
WHERE ls.code='COMPANY_CATEGORY'
  AND NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code='INC_ASSOC');
