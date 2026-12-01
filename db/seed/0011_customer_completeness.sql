-- =============================================================================
-- 0011_customer_completeness.sql
-- Fills common gaps a council customer/contact register expects. These are
-- metadata-driven custom fields (stored in customer.custom_data), so they show
-- on the customer form automatically and need no schema/API changes.
--
--   • Business identifiers: ABN, ACN, GST registration
--   • Contact preferences: preferred channel + do-not-contact
--   • Concession details: card type / number / expiry (for pensioner rebates)
--   • Person lifecycle: date of birth, deceased flag + date of death
-- =============================================================================

-- ---- Lookup sets ------------------------------------------------------------
INSERT INTO meta.lookup_set (code, name, is_system) VALUES
    ('CONTACT_CHANNEL',      'Preferred Contact Method', true),
    ('CONCESSION_CARD_TYPE', 'Concession Card Type',     true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls
JOIN (VALUES
    ('EMAIL','Email',10),('SMS','SMS',20),('POST','Post',30),('PHONE','Phone',40)
) AS v(code,label,ord) ON ls.code='CONTACT_CHANNEL'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls
JOIN (VALUES
    ('PCC','Pensioner Concession Card',10),
    ('HCC','Health Care Card',20),
    ('DVA_GOLD','DVA Gold Card',30),
    ('DVA_WHITE','DVA White Card',40),
    ('CSHC','Commonwealth Seniors Health Card',50),
    ('OTHER','Other',60)
) AS v(code,label,ord) ON ls.code='CONCESSION_CARD_TYPE'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);

-- ---- Custom fields (jsonb / custom_data) ------------------------------------
INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, storage_column, lookup_set_id, is_custom, is_system,
     form_label, query_label, field_group, is_mandatory, is_readonly, is_calculated, display_order,
     auto_increment, sequence_id, empty_text, hint_text)
SELECT e.id, v.code, v.dtype, 'jsonb', NULL,
       (SELECT id FROM meta.lookup_set WHERE code = v.lset),
       true, true, v.flabel, v.qlabel, v.grp, false, false, false, v.ord,
       false, NULL, v.empty, v.hint
FROM meta.entity_definition e
CROSS JOIN (VALUES
    ('abn',                 'string'::text, NULL::text,                'ABN'::text,                     'ABN'::text,             'Business'::text,   200, NULL::text,   'Australian Business Number (for a business customer).'::text),
    ('acn',                 'string',       NULL,                      'ACN',                           'ACN',                   'Business',         205, NULL,          'Australian Company Number.'),
    ('gst_registered',      'boolean',      NULL,                      'Registered for GST',            'GST',                   'Business',         210, NULL,          NULL),
    ('preferred_channel',   'lookup',       'CONTACT_CHANNEL',         'Preferred contact method',      'Preferred Contact',     'Contact',          215, 'Select…',      'How this customer prefers to be contacted.'),
    ('do_not_contact',      'boolean',      NULL,                      'Do not contact',                'Do Not Contact',        'Contact',          220, NULL,          'Suppress non-essential contact.'),
    ('concession_card_type','lookup',       'CONCESSION_CARD_TYPE',    'Concession card',               'Concession Card',       'Concession',       225, 'Select…',      'For pensioner / concession rebates.'),
    ('concession_card_number','string',     NULL,                      'Concession card number',        'Card No.',              'Concession',       230, NULL,          NULL),
    ('concession_valid_to', 'date',         NULL,                      'Concession valid to',           'Valid To',              'Concession',       235, NULL,          'Card expiry date.'),
    ('date_of_birth',       'date',         NULL,                      'Date of birth',                 'DOB',                   'Identification',   240, NULL,          NULL),
    ('deceased',            'boolean',      NULL,                      'Deceased',                      'Deceased',              'Identification',   245, NULL,          NULL),
    ('date_of_death',       'date',         NULL,                      'Date of death',                 'Date of Death',         'Identification',   250, NULL,          NULL)
) AS v(code, dtype, lset, flabel, qlabel, grp, ord, empty, hint)
WHERE e.code = 'customer'
ON CONFLICT (entity_id, code) DO NOTHING;
