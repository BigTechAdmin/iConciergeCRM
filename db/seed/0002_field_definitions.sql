-- =============================================================================
-- SEED 0002_field_definitions.sql
-- Registers entities, sequences, the Property field configuration (core +
-- custom fields), a UI presentation rule, and the "All Properties" grid view.
-- This demonstrates the full field-config engine end to end.
-- =============================================================================

-- ---- Entities --------------------------------------------------------------
INSERT INTO meta.entity_definition (code, name, plural_name, schema_name, table_name) VALUES
    ('property',   'Property',   'Properties',   'property', 'property'),
    ('parcel',     'Parcel',     'Parcels',      'property', 'parcel'),
    ('street',     'Street',     'Streets',      'property', 'street'),
    ('improvement','Improvement','Improvements', 'property', 'improvement')
ON CONFLICT (code) DO NOTHING;

-- ---- Sequences that drive auto-increment fields ----------------------------
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
    ('PROPERTY_NUMBER', 'Property Number', 'P', 100001, 6),
    ('PARCEL_NUMBER',   'Parcel Number',   '',  10000001, 8)
ON CONFLICT (code) DO NOTHING;

-- ---- Property field definitions -------------------------------------------
-- Core, column-backed fields (system-shipped, protected)
INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, storage_column, is_custom, is_system,
     form_label, query_label, field_group, is_mandatory, is_readonly, display_order,
     auto_increment, sequence_id, empty_text, hint_text)
SELECT e.id, 'property_number', 'string', 'column', 'property_number', false, true,
       'Property Number', 'Property No.', 'Identification', true, true, 5,
       true, (SELECT id FROM meta.sequence_generator WHERE code='PROPERTY_NUMBER'),
       null, 'System-assigned unique property identifier.'
FROM meta.entity_definition e WHERE e.code='property'
ON CONFLICT (entity_id, code) DO NOTHING;

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, storage_column, is_custom, is_system,
     form_label, query_label, field_group, is_mandatory, display_order, empty_text, hint_text)
SELECT e.id, 'formatted_address', 'string', 'column', 'formatted_address', false, true,
       'Address', 'Address', 'Address', true, 10,
       'Enter the full address', 'The property''s display address.'
FROM meta.entity_definition e WHERE e.code='property'
ON CONFLICT (entity_id, code) DO NOTHING;

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, storage_column, lookup_set_id, is_custom, is_system,
     form_label, query_label, field_group, display_order, empty_text, hint_text)
SELECT e.id, 'classification', 'lookup', 'column', 'classification_id',
       (SELECT id FROM meta.lookup_set WHERE code='PROPERTY_CLASSIFICATION'), false, true,
       'Classification', 'Classification', 'Planning', 20,
       'Select a zoning classification', 'Land-use zoning applied to the property.'
FROM meta.entity_definition e WHERE e.code='property'
ON CONFLICT (entity_id, code) DO NOTHING;

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, storage_column, is_custom, is_system,
     form_label, query_label, field_group, display_order, hint_text)
SELECT e.id, 'rate_assessment_number', 'string', 'column', 'rate_assessment_number', false, true,
       'Rate Assessment No.', 'Assessment No.', 'Rating', 30,
       'Links this property to the rating module.'
FROM meta.entity_definition e WHERE e.code='property'
ON CONFLICT (entity_id, code) DO NOTHING;

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, storage_column, is_custom, is_system,
     form_label, query_label, field_group, display_order, max_length)
SELECT e.id, 'property_name', 'string', 'column', 'property_name', false, true,
       'Property Name', 'Property Name', 'Identification', 40, 120
FROM meta.entity_definition e WHERE e.code='property'
ON CONFLICT (entity_id, code) DO NOTHING;

-- Custom fields (admin-created; stored in the property.custom_data jsonb bag)
-- These are exactly the extra columns visible in the iConcierge screenshot.
INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, lookup_set_id, is_custom, is_system,
     form_label, query_label, field_group, display_order, empty_text, hint_text)
SELECT e.id, 'resident_parking_area', 'lookup', 'jsonb',
       (SELECT id FROM meta.lookup_set WHERE code='RESIDENT_PARKING_AREA'), true, false,
       'Resident Parking Area', 'Resident Parking Area', 'Waste & Parking', 50,
       'Not in a resident permit area', 'Resident parking permit area, if any.'
FROM meta.entity_definition e WHERE e.code='property'
ON CONFLICT (entity_id, code) DO NOTHING;

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, lookup_set_id, is_custom, is_system,
     form_label, query_label, field_group, is_mandatory, display_order, empty_text, is_visible)
SELECT e.id, 'bin_collection_day', 'lookup', 'jsonb',
       (SELECT id FROM meta.lookup_set WHERE code='BIN_COLLECTION_DAY'), true, false,
       'Bin Collection Day', 'Bin Collection Day', 'Waste & Parking', false, 60,
       'Not scheduled', false  -- build 36: the kerbside panel shows each bin's day instead
FROM meta.entity_definition e WHERE e.code='property'
ON CONFLICT (entity_id, code) DO NOTHING;

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, lookup_set_id, is_custom, is_system,
     form_label, query_label, field_group, display_order, empty_text, is_visible)
SELECT e.id, 'collection_zone', 'lookup', 'jsonb',
       (SELECT id FROM meta.lookup_set WHERE code='COLLECTION_ZONE'), true, false,
       'Collection Zone', 'Collection Zone', 'Waste & Parking', 70, 'Unzoned', false  -- build 36: the kerbside panel's zone instead
FROM meta.entity_definition e WHERE e.code='property'
ON CONFLICT (entity_id, code) DO NOTHING;

-- Money field demonstrating format, initial value and a red-for-negative rule
INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, is_custom, is_system,
     form_label, query_label, field_group, display_order,
     format_pattern, format_error_message, initial_value, empty_text)
SELECT e.id, 'rates_balance', 'money', 'jsonb', true, false,
       'Rates Balance', 'Balance', 'Rating', 80,
       '#,##0.00', 'Enter a valid dollar amount', '0.00', '$0.00'
FROM meta.entity_definition e WHERE e.code='property'
ON CONFLICT (entity_id, code) DO NOTHING;

-- Phone field demonstrating input mask + regex validation.
-- Hidden by default (is_visible=false): the owner's phone now lives on the linked
-- customer record, so this property-level field is redundant. It remains in the
-- metadata (re-enable it under Configure Fields if a council ever wants it).
INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, is_custom, is_system, is_visible,
     form_label, query_label, field_group, display_order,
     input_mask, validation_regex, validation_error_message, empty_text, hint_text)
SELECT e.id, 'owner_contact_phone', 'string', 'jsonb', true, false, false,
       'Owner Contact Phone', 'Contact Phone', 'Contact', 90,
       NULL, '^[0-9()+\- ]{6,20}$', 'Enter a valid phone number',
       'e.g. (02) 1234 5678', 'Landline or mobile — any common format is fine.'
FROM meta.entity_definition e WHERE e.code='property'
ON CONFLICT (entity_id, code) DO NOTHING;

-- Date field demonstrating an initial value token ({TODAY}) and display format
INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, is_custom, is_system,
     form_label, query_label, field_group, display_order,
     initial_value, format_pattern, format_error_message)
SELECT e.id, 'next_inspection_date', 'date', 'jsonb', true, false,
       'Next Inspection Date', 'Next Inspection', 'Compliance', 100,
       '{TODAY}', 'DD/MM/YYYY', 'Enter a valid date (DD/MM/YYYY)'
FROM meta.entity_definition e WHERE e.code='property'
ON CONFLICT (entity_id, code) DO NOTHING;

-- Title (Lot/Plan) and Owners — denormalised, maintained by triggers (0011)
INSERT INTO meta.field_definition (entity_id, code, data_type_code, storage_kind, storage_column, is_custom, is_system, form_label, query_label, field_group, is_readonly, display_order, empty_text)
SELECT e.id, 'title_display', 'string', 'column', 'title_display', false, true, 'Title', 'Title (Lot/Plan)', 'Title', true, 15, '—'
FROM meta.entity_definition e WHERE e.code='property' ON CONFLICT (entity_id, code) DO NOTHING;

INSERT INTO meta.field_definition (entity_id, code, data_type_code, storage_kind, storage_column, is_custom, is_system, form_label, query_label, field_group, is_readonly, display_order, empty_text)
SELECT e.id, 'owners_display', 'string', 'column', 'owners_display', false, true, 'Owners Name', 'Owners Name', 'Ownership', true, 25, 'No current owner'
FROM meta.entity_definition e WHERE e.code='property' ON CONFLICT (entity_id, code) DO NOTHING;

-- ---- UI presentation rule: show a negative rates balance in red ------------
INSERT INTO meta.ui_presentation_rule (field_id, name, condition_language, condition_expression, style, priority)
SELECT fd.id, 'Negative balance in red', 'expr', 'value < 0',
       '{"color":"#c0392b","fontWeight":"bold"}'::jsonb, 10
FROM meta.field_definition fd
JOIN meta.entity_definition e ON e.id = fd.entity_id
WHERE e.code='property' AND fd.code='rates_balance';

-- ---- Grid view: "All Properties" (the iConcierge-style search screen) -------
INSERT INTO meta.grid_view (entity_id, code, name, is_default, page_size, base_filter, row_actions)
SELECT e.id, 'ALL_PROPERTIES', 'Property', true, 20, '{"status":"active"}'::jsonb,
       '[
          {"code":"view",        "label":"View",                 "icon":"eye"},
          {"code":"edit",        "label":"Edit Property",        "icon":"pencil",   "permission":"property.property.edit"},
          {"code":"subdivide",   "label":"Subdivide",            "icon":"scissors", "permission":"property.transfer.edit"},
          {"code":"parcels",     "label":"Parcels & Titles",     "icon":"map"},
          {"code":"attributes",  "label":"Attributes / Messages","icon":"flag"},
          {"code":"improvements","label":"Improvements",         "icon":"home"},
          {"code":"attach",      "label":"Attach Document",      "icon":"paperclip","permission":"property.attachment.add"},
          {"code":"ownership",   "label":"Change of Ownership",  "icon":"users",    "permission":"property.transfer.edit"},
          {"code":"audit",       "label":"Audit History",        "icon":"history"},
          {"code":"show_customer",        "label":"Show Customer",        "icon":"user",   "future":true, "module":"customers",        "moduleLabel":"Customers"},
          {"code":"show_rates",           "label":"Show Rates",           "icon":"dollar", "future":true, "module":"rates",            "moduleLabel":"Rates"},
          {"code":"pay_rates",            "label":"Pay Rates",            "icon":"dollar", "future":true, "module":"rates",            "moduleLabel":"Rates"},
          {"code":"show_payments",        "label":"Show Payments",        "icon":"dollar", "future":true, "module":"finance",          "moduleLabel":"Payments"},
          {"code":"show_service_requests","label":"Show Service Requests","icon":"bell",   "future":true, "module":"service_requests", "moduleLabel":"Service Requests"},
          {"code":"show_waste_bookings",  "label":"Show Waste Bookings",  "icon":"truck",  "future":true, "module":"waste",            "moduleLabel":"Waste"},
          {"code":"add_dangerous_dog",    "label":"Add a Dangerous Dog",  "icon":"paw",    "future":true, "module":"animals",          "moduleLabel":"Animals"},
          {"code":"view_dangerous_dog",   "label":"View Dangerous Dog",   "icon":"paw",    "future":true, "module":"animals",          "moduleLabel":"Animals"}
        ]'::jsonb
FROM meta.entity_definition e WHERE e.code='property'
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.grid_column (grid_view_id, field_id, display_order, is_filterable, is_sortable, filter_operator)
SELECT gv.id, fd.id, c.ord, true, true, c.op
FROM meta.grid_view gv
JOIN meta.entity_definition e ON e.id = gv.entity_id AND e.code='property'
JOIN (VALUES
    ('formatted_address',10,'contains'),
    ('title_display',15,'contains'),
    ('classification',20,'contains'),
    ('owners_display',25,'contains')
) AS c(field_code, ord, op) ON true
JOIN meta.field_definition fd ON fd.entity_id = e.id AND fd.code = c.field_code
WHERE gv.code='ALL_PROPERTIES'
ON CONFLICT (grid_view_id, field_id) DO NOTHING;
