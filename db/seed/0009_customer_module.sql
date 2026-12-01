-- =============================================================================
-- 0009_customer_module.sql
-- Registers the Customer module in the metadata engine so it behaves exactly
-- like Property: a configurable grid, editable dropdowns, custom fields, and a
-- council-controlled number format. Idempotent (guards on every insert).
-- =============================================================================

-- ---- Entity ----------------------------------------------------------------
INSERT INTO meta.entity_definition (code, name, plural_name, schema_name, table_name) VALUES
    ('customer', 'Customer', 'Customers', 'property', 'customer')
ON CONFLICT (code) DO NOTHING;

-- ---- Number format (sequential; editable in Number Formats) ----------------
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
    ('CUSTOMER_NUMBER', 'Customer Number', 'C', 1, 6)
ON CONFLICT (code) DO NOTHING;

-- ---- Lookup sets + values (all council-editable) ---------------------------
INSERT INTO meta.lookup_set (code, name, is_system) VALUES
    ('TITLE',              'Customer Title',            true),
    ('COMPANY_CATEGORY',   'Company Category',          true),
    ('CUSTOMER_TYPE',      'Customer Type',             true),
    ('RESIDENTIAL_STATUS', 'Residential Status',        true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls
JOIN (VALUES
    ('MR','Mr',10),('MRS','Mrs',20),('MS','Ms',30),('MISS','Miss',40),('DR','Dr',50),
    ('PROF','Prof',60),('JUSTICE','Justice',70),('SIR','Sir',80),('UNKNOWN','Unknown',90)
) AS v(code,label,ord) ON ls.code='TITLE'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls
JOIN (VALUES
    ('SOLE','Sole Trader',10),('COMPANY','Company',20),('PARTNERSHIP','Partnership',30),
    ('TRUST','Trust',40),('GOVT','Government',50),('NFP','Not-for-profit',60),
    ('COMMUNITY','Community Group',70),('OTHER','Other',80)
) AS v(code,label,ord) ON ls.code='COMPANY_CATEGORY'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls
JOIN (VALUES
    ('RATEPAYER','Ratepayer',10),('RENTER','Renter',20),('BUSINESS','Business',30),
    ('OWNER','Owner',40),('OCCUPIER','Occupier',50),('RESIDENT','Resident',60),('OTHER','Other',70)
) AS v(code,label,ord) ON ls.code='CUSTOMER_TYPE'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls
JOIN (VALUES
    ('OWN_OCCUPY','I live in and own this property',10),
    ('OWN_ONLY','I own and do not live in this property',20),
    ('RENT_OCCUPY','I rent and live in this property',30),
    ('RENT_OUT','I own and rent out this property',40),
    ('MANAGE','I manage this property',50)
) AS v(code,label,ord) ON ls.code='RESIDENTIAL_STATUS'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);

-- ---- Field definitions -----------------------------------------------------
INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, storage_column, lookup_set_id, is_custom, is_system,
     form_label, query_label, field_group, is_mandatory, is_readonly, is_calculated, display_order,
     auto_increment, sequence_id, empty_text, hint_text)
SELECT e.id, v.code, v.dtype, v.skind, v.scol,
       (SELECT id FROM meta.lookup_set WHERE code = v.lset),
       false, true, v.flabel, v.qlabel, v.grp, v.mand, v.ro, v.calc, v.ord,
       v.autoinc, (SELECT id FROM meta.sequence_generator WHERE code = v.seq),
       v.empty, v.hint
FROM meta.entity_definition e
CROSS JOIN (VALUES
    ('customer_number',   'string'::text,'column'::text,'customer_number'::text, NULL::text,           'Customer ID'::text,           'ID'::text,           'Identification'::text, true,  true,  false, 5,   true,  'CUSTOMER_NUMBER'::text, NULL::text,         'System-assigned unique customer identifier.'::text),
    ('full_name',         'string',      'column',      'full_name',             NULL,                 'Name',                        'Name',               'Identification',       false, true,  false, 15,  false, NULL,                   NULL,               'Composed from the name fields.'),
    ('title',             'lookup',      'column',      'title_id',              'TITLE',              'Title',                       'Title',              'Name',                 false, false, false, 20,  false, NULL,                   'Select…',          NULL),
    ('first_name',        'string',      'column',      'first_name',            NULL,                 'First Name',                  'First Name',         'Name',                 false, false, false, 25,  false, NULL,                   NULL,               'Required for a person.'),
    ('middle_names',      'string',      'column',      'middle_names',          NULL,                 'Middle Names',                'Middle Names',       'Name',                 false, false, false, 30,  false, NULL,                   NULL,               NULL),
    ('last_name',         'string',      'column',      'last_name',             NULL,                 'Last Name',                   'Last Name',          'Name',                 false, false, false, 35,  false, NULL,                   NULL,               'Required for a person.'),
    ('business_name',     'string',      'column',      'business_name',         NULL,                 'Business / Trading Name',     'Business',           'Name',                 false, false, false, 40,  false, NULL,                   NULL,               'For a business/organisation customer.'),
    ('phone',             'string',      'column',      'phone',                 NULL,                 'Phone',                       'Phone',              'Contact',              false, false, false, 45,  false, NULL,                   NULL,               NULL),
    ('mobile',            'string',      'column',      'mobile',                NULL,                 'Mobile',                      'Mobile',             'Contact',              true,  false, false, 50,  false, NULL,                   NULL,               NULL),
    ('email',             'string',      'column',      'email',                 NULL,                 'Email Address',               'Email',              'Contact',              true,  false, false, 55,  false, NULL,                   'name@example.com', NULL),
    ('customer_type',     'lookup',      'column',      'customer_type_id',      'CUSTOMER_TYPE',      'Customer Type',               'Type',               'Account',              false, false, false, 60,  false, NULL,                   'Select…',          'Ratepayer, renter, business, etc.'),
    ('company_category',  'lookup',      'column',      'company_category_id',   'COMPANY_CATEGORY',   'Company Category',            'Company Category',   'Account',              false, false, false, 65,  false, NULL,                   'Select…',          NULL),
    ('debtor_number',     'string',      'column',      'debtor_number',         NULL,                 'Debtor Number',               'Debtor No.',         'Account',              false, false, false, 70,  false, NULL,                   NULL,               NULL),
    ('subsidy_percentage','decimal',     'column',      'subsidy_percentage',    NULL,                 'Subsidy Percentage',          'Subsidy %',          'Account',              false, false, false, 75,  false, NULL,                   NULL,               NULL),
    ('is_pensioner',      'boolean',     'column',      'is_pensioner',          NULL,                 'Pensioner',                   'Pensioner',          'Account',              false, false, false, 80,  false, NULL,                   NULL,               NULL),
    ('postal_line1',      'string',      'column',      'postal_line1',          NULL,                 'Postal Address Line 1',       'Postal Line 1',      'Postal Address',       false, false, false, 85,  false, NULL,                   NULL,               'Used when the customer has no linked property.'),
    ('postal_line2',      'string',      'column',      'postal_line2',          NULL,                 'Postal Address Line 2',       'Postal Line 2',      'Postal Address',       false, false, false, 90,  false, NULL,                   NULL,               NULL),
    ('postal_suburb',     'string',      'column',      'postal_suburb',         NULL,                 'Postal Suburb',               'Postal Suburb',      'Postal Address',       false, false, false, 95,  false, NULL,                   NULL,               NULL),
    ('postal_state',      'string',      'column',      'postal_state',          NULL,                 'Postal State',                'Postal State',       'Postal Address',       false, false, false, 100, false, NULL,                   NULL,               NULL),
    ('postal_postcode',   'string',      'column',      'postal_postcode',       NULL,                 'Postal Postcode',             'Postcode',           'Postal Address',       false, false, false, 105, false, NULL,                   NULL,               NULL)
) AS v(code, dtype, skind, scol, lset, flabel, qlabel, grp, mand, ro, calc, ord, autoinc, seq, empty, hint)
WHERE e.code = 'customer'
ON CONFLICT (entity_id, code) DO NOTHING;

-- ---- Grid view + cog menu --------------------------------------------------
INSERT INTO meta.grid_view (entity_id, code, name, is_default, page_size, base_filter, row_actions)
SELECT e.id, 'ALL_CUSTOMERS', 'Customers', true, 20, '{"is_active": true}'::jsonb,
       '[
          {"code":"view",                  "label":"360° View",                      "icon":"eye"},
          {"code":"edit",                  "label":"Edit",                           "icon":"pencil"},
          {"code":"delete",                "label":"Delete",                         "icon":"trash"},
          {"code":"properties",            "label":"Show Property Information",       "icon":"home"},
          {"code":"merge",                 "label":"Merge duplicate…",               "icon":"users"},
          {"code":"ai_service_request",    "label":"AI Service Request",             "icon":"sparkle"},
          {"code":"create_service_request","label":"Create Service Request",         "icon":"plus"},
          {"code":"show_service_requests", "label":"Show Service Requests",          "icon":"bell"},
          {"code":"create_venue_booking",  "label":"Create a Venue Booking",         "icon":"home"},
          {"code":"show_venue_bookings",   "label":"Show Venue Bookings",            "icon":"search"},
          {"code":"book_waste",            "label":"Book a Waste Collection",        "icon":"truck"},
          {"code":"show_waste_bookings",   "label":"Show Waste Collection Bookings", "icon":"search"},
          {"code":"book_appointment",      "label":"Book an Appointment",            "icon":"calendar"},
          {"code":"direct_debit",          "label":"Direct Debit",                   "icon":"dollar"},
          {"code":"hardship",              "label":"Hardship Application",           "icon":"dollar"},
          {"code":"show_payments",         "label":"Show Customer Payments",         "icon":"dollar"},
          {"code":"send_sms",              "label":"Send SMS",                       "icon":"mail"},
          {"code":"show_communications",   "label":"Show Customer Communications",   "icon":"mail"},
          {"code":"generate_password",     "label":"Generate Password",              "icon":"key"},
          {"code":"reset_portal_mfa",      "label":"Reset Two-Factor Sign-in",       "icon":"key"},
          {"code":"councillors",           "label":"Councillors",                    "icon":"users"}
        ]'::jsonb
FROM meta.entity_definition e WHERE e.code='customer'
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.grid_column (grid_view_id, field_id, display_order, is_filterable, is_sortable, filter_operator)
SELECT gv.id, fd.id, c.ord, true, true, 'contains'
FROM meta.grid_view gv
JOIN meta.entity_definition e ON e.id = gv.entity_id AND e.code='customer'
JOIN (VALUES
    ('customer_number',10),('title',20),('full_name',30),('phone',40),('mobile',50),('email',60)
) AS c(field_code, ord) ON true
JOIN meta.field_definition fd ON fd.entity_id = e.id AND fd.code = c.field_code
WHERE gv.code='ALL_CUSTOMERS'
ON CONFLICT (grid_view_id, field_id) DO NOTHING;

-- ---- Backfill any customers that had no number (legacy rows) ----------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM property.customer WHERE customer_number IS NULL OR btrim(customer_number)='' LOOP
    UPDATE property.customer SET customer_number = meta.next_sequence_value('CUSTOMER_NUMBER') WHERE id = r.id;
  END LOOP;
END $$;

-- Advance the generator past the pre-seeded sample customers (C000001/C000002)
-- so the first runtime customer continues the C-series without colliding with
-- them. Not coupled to the sample count — it reads the highest C-number.
UPDATE meta.sequence_generator sg
   SET next_value = GREATEST(
         sg.next_value,
         (SELECT COALESCE(MAX(substring(customer_number FROM '^C0*([0-9]+)$')::bigint), 0) + 1
            FROM property.customer
           WHERE customer_number ~ '^C[0-9]+$'))
 WHERE sg.code = 'CUSTOMER_NUMBER';
