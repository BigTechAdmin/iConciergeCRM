-- 0456_resident_signup_and_account_details.sql
-- Idempotent. Adds only: no row is changed or removed.
--
-- =============================================================================
-- THE DETAILS A RESIDENT IS ASKED FOR ON MY ACCOUNT (crm-2026-11-05c)
--
-- 1. "Registered for GST" was a tick with nothing behind it. A council that
--    bills a business needs the ABN and the name the business trades under, so
--    ticking it now asks for them. ABN and GST were demonstration data until
--    now (db/seed/0011), so a council that did not load the demonstration had
--    neither; they are added here if missing, with the legal entity name
--    beside them. The trading name is the customer's own business_name column,
--    which already exists, so it is not repeated as a custom field.
--
-- 2. A driver's licence number is no use without the state that issued it and
--    the date it expires, so those come with it.
--
-- 3. The states and territories, as a list the app can offer.
--
-- Every field is a custom (jsonb) field on the customer, so it appears in the
-- staff field designer like any other and a council can hide or relabel it.
-- ON CONFLICT DO NOTHING throughout: a council that already has a field with
-- one of these codes keeps its own.
-- =============================================================================

INSERT INTO meta.lookup_set (code, name, is_system) VALUES
    ('AU_STATE', 'State or territory', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls
JOIN (VALUES
    ('NSW','New South Wales',10), ('VIC','Victoria',20), ('QLD','Queensland',30),
    ('WA','Western Australia',40), ('SA','South Australia',50), ('TAS','Tasmania',60),
    ('ACT','Australian Capital Territory',70), ('NT','Northern Territory',80)
) AS v(code,label,ord) ON ls.code='AU_STATE'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, storage_column, lookup_set_id, is_custom, is_system,
     form_label, query_label, field_group, is_mandatory, is_readonly, is_calculated, display_order,
     auto_increment, sequence_id, empty_text, hint_text, max_length)
SELECT e.id, v.code, v.dtype, 'jsonb', NULL,
       (SELECT id FROM meta.lookup_set WHERE code = v.lset),
       true, true, v.flabel, v.qlabel, v.grp, false, false, false, v.ord,
       false, NULL, v.empty, v.hint, v.maxlen
FROM meta.entity_definition e
CROSS JOIN (VALUES
    ('gst_registered',         'boolean'::text, NULL::text, 'Registered for GST'::text,       'GST'::text,            'Business'::text,       210, NULL::text, NULL::text, NULL::int),
    ('abn',                    'string',        NULL,       'ABN',                            'ABN',                  'Business',             211, NULL,       '11 digits, as on the ABN register.', 14),
    ('entity_name',            'string',        NULL,       'Company or entity name',         'Entity Name',          'Business',             213, NULL,       'The legal name on the ABN, if it is different.', 200),
    ('drivers_licence_number', 'string',        NULL,       'Driver licence number',          'Licence No.',          'Identification',       241, NULL,       NULL, 20),
    ('drivers_licence_state',  'lookup',        'AU_STATE', 'Licence state or territory',     'Licence State',        'Identification',       242, 'Select…',  NULL, NULL),
    ('drivers_licence_expiry', 'date',          NULL,       'Licence expiry date',            'Licence Expiry',       'Identification',       243, NULL,       NULL, NULL)
) AS v(code, dtype, lset, flabel, qlabel, grp, ord, empty, hint, maxlen)
WHERE e.code = 'customer'
ON CONFLICT (entity_id, code) DO NOTHING;
