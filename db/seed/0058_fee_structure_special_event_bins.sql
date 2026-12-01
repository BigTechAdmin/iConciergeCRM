-- =============================================================================
-- 0057_fee_structure_special_event_bins.sql
--
-- A complete, ready-to-open worked example of a composable fee structure —
-- "Special Event Bins" — plus a thorough scaffold of council fee categories so
-- EVERY fee lives in the Fees module. All the underlying rates are ordinary
-- Fees & Charges items (per-unit, flat, bond); the structure just composes them
-- and binds the per-unit ones to drivers the booking form collects. Idempotent.
-- =============================================================================

-- --- Thorough fee-category scaffold (grouped by owning module) ----------------
INSERT INTO property.fee_category (code, name, module_code, sort_order) VALUES
  ('WASTE',       'Waste & Cleansing',              'waste',          70),
  ('VENUE',       'Venue & Facility Hire',          'bookings',       55),
  ('BUILDING',    'Building & Construction',         'building',       45),
  ('WATER',       'Water, Sewer & Trade Waste',      'water',          80),
  ('CEMETERY',    'Cemeteries & Memorials',          'cemeteries',     90),
  ('RANGER',      'Ranger, Parking & Impounding',    'ranger',        100),
  ('LIBRARY',     'Library & Cultural',              'library',       110),
  ('ENVHEALTH',   'Environmental Health',            'health',         35),
  ('GOVERNANCE',  'Governance & Information (GIPA)',  'governance',    120),
  ('INFRA',       'Roads, Footpaths & Infrastructure','infrastructure',130),
  ('CHILDREN',    'Children''s & Family Services',    'children',      140),
  ('TOURISM',     'Tourism, Events & Caravan Parks',  'tourism',       150)
ON CONFLICT (code) DO NOTHING;

-- --- The fee items behind Special Event Bins (all in the Fees module) ---------
INSERT INTO property.fee (fee_code, name, category_id, module_code, fee_kind, unit_label, gst_treatment, gl_account_code, is_statutory, allow_waiver)
SELECT v.fee_code, v.name, c.id, 'waste', v.fee_kind, v.unit_label, v.gst, v.gl, false, v.waiv
FROM (VALUES
  ('SEB_BIN_HIRE',    'Special Event Bin hire',                 'WASTE', 'per_unit', 'per bin',        'gst',      '4400', true),
  ('SEB_COLLECTION',  'Special Event Bin collection / admin',   'WASTE', 'per_unit', 'per collection', 'gst',      '4400', true),
  ('SEB_DELIVERY',    'Special Event Bins delivery & pickup',   'WASTE', 'flat',     NULL,             'gst',      '4400', true),
  ('SEB_BOND',        'Special Event Bins bond',                'WASTE', 'bond',     NULL,             'gst_free', '2500', false),
  ('WASTE_EXTRA_COLL','Extra bulky-waste collection (over entitlement)','WASTE','flat',NULL,           'gst_free', '4400', true)
) AS v(fee_code,name,cat,fee_kind,unit_label,gst,gl,waiv)
LEFT JOIN property.fee_category c ON c.code = v.cat
ON CONFLICT (fee_code) DO NOTHING;

-- This year's adopted amounts.
INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount, adopted_date)
SELECT f.id, fy.id, v.amount, fy.start_date
FROM (VALUES
  ('SEB_BIN_HIRE',    22.00),
  ('SEB_COLLECTION',  45.00),
  ('SEB_DELIVERY',    60.00),
  ('SEB_BOND',       200.00),
  ('WASTE_EXTRA_COLL',55.00)
) AS v(fee_code, amount)
JOIN property.fee f ON f.fee_code = v.fee_code
JOIN property.financial_year fy ON fy.is_current
ON CONFLICT (fee_id, financial_year_id) DO NOTHING;

-- --- The composable structure --------------------------------------------------
INSERT INTO property.fee_structure (code, name, description, module_code)
VALUES ('SPECIAL_EVENT_BINS', 'Special Event Bins',
        'Hire of event bins with one or more scheduled collections, delivery & pickup, and a refundable bond. Priced by the number of bins and the number of collections.',
        'waste')
ON CONFLICT (code) DO NOTHING;

-- Drivers the booking form collects.
INSERT INTO property.fee_structure_driver (structure_id, key, label, input_type, min_value, sort_order)
SELECT s.id, d.key, d.label, d.input_type, d.min_value, d.sort_order
FROM property.fee_structure s
CROSS JOIN (VALUES
  ('bins',        'Number of bins',        'number', 1::numeric, 10),
  ('collections', 'Number of collections', 'number', 1::numeric, 20)
) AS d(key,label,input_type,min_value,sort_order)
WHERE s.code = 'SPECIAL_EVENT_BINS'
ON CONFLICT (structure_id, key) DO NOTHING;

-- Components (only inserted if not already present, so re-seeding is safe).
INSERT INTO property.fee_structure_component (structure_id, name, charge_type, driver_key, fee_id, sort_order)
SELECT s.id, comp.name, comp.charge_type, comp.driver_key, f.id, comp.sort_order
FROM property.fee_structure s
CROSS JOIN (VALUES
  ('Bin hire',                  'per_unit', 'bins'::text,        'SEB_BIN_HIRE',   10),
  ('Collection / admin charge', 'per_unit', 'collections'::text, 'SEB_COLLECTION', 20),
  ('Delivery & pickup',         'flat',     NULL::text,          'SEB_DELIVERY',   30),
  ('Bond',                      'bond',     NULL::text,          'SEB_BOND',       40)
) AS comp(name,charge_type,driver_key,fee_code,sort_order)
LEFT JOIN property.fee f ON f.fee_code = comp.fee_code
WHERE s.code = 'SPECIAL_EVENT_BINS'
  AND NOT EXISTS (SELECT 1 FROM property.fee_structure_component x WHERE x.structure_id = s.id AND x.name = comp.name);
