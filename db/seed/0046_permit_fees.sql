-- =============================================================================
-- 0046_permit_fees.sql
--
-- (1) Links permit types to the Fees & Charges schedule so a permit's fee comes
--     from the one adopted fee catalogue (amount + GL revenue account), and
-- (2) adds more permit types — commercial use of parks & public reserves
--     (personal training, group fitness / boot camp, commercial dog walking,
--     photography/filming, park stalls, weddings). Idempotent.
-- =============================================================================

-- --- A Permits fee category + adopted permit fees ----------------------------
INSERT INTO property.fee_category (code, name, module_code, sort_order) VALUES
  ('PERMITS', 'Permits & Approvals', 'permits', 70)
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.fee (fee_code, name, category_id, module_code, fee_kind, gst_treatment, gl_account_code, is_statutory, allow_waiver)
SELECT v.fee_code, v.name, c.id, 'permits', 'flat', 'gst_free', '4400', v.stat, true
FROM (VALUES
  ('PERMIT_FOOD',    'Food business registration',   true),
  ('PERMIT_DINING',  'Footpath / outdoor dining',    false),
  ('PERMIT_TREE',    'Tree removal / pruning permit', true),
  ('PERMIT_SKIP',    'Skip bin placement',           false),
  ('PERMIT_BUSK',    'Busking permit',               false),
  ('PERMIT_PT',      'Personal training (parks)',    false),
  ('PERMIT_FITNESS', 'Group fitness / boot camp',    false),
  ('PERMIT_FILMING', 'Filming / commercial photography', false),
  ('PERMIT_STALL',   'Park stall / market site',     false)
) AS v(fee_code,name,stat)
LEFT JOIN property.fee_category c ON c.code='PERMITS'
ON CONFLICT (fee_code) DO NOTHING;

INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount, adopted_date)
SELECT f.id, fy.id, v.amount, fy.start_date
FROM (VALUES
  ('PERMIT_FOOD', 350.00), ('PERMIT_DINING', 520.00), ('PERMIT_TREE', 120.00),
  ('PERMIT_SKIP', 90.00), ('PERMIT_BUSK', 40.00), ('PERMIT_PT', 210.00),
  ('PERMIT_FITNESS', 360.00), ('PERMIT_FILMING', 450.00), ('PERMIT_STALL', 130.00)
) AS v(fee_code, amount)
JOIN property.fee f ON f.fee_code=v.fee_code
CROSS JOIN property.financial_year fy
WHERE fy.is_current
ON CONFLICT (fee_id, financial_year_id) DO NOTHING;

-- --- New permit types: commercial use of parks & public reserves -------------
INSERT INTO property.permit_type (code, name, category, default_fee, term_months, requires_inspection, requires_property, statutory_reference, sort_order) VALUES
  ('PT_PARK',        'Personal training (parks)',            'parks', 210, 12, false, false, 's68 LGA 1993', 190),
  ('GROUP_FITNESS',  'Group fitness / boot camp',            'parks', 360, 12, false, false, 's68 LGA 1993', 191),
  ('DOG_WALKING',    'Commercial dog walking',               'parks', 180, 12, false, false, 's68 LGA 1993', 192),
  ('PARK_PHOTO',     'Commercial photography / filming (reserve)','parks', 450, 1, false, false, 'LGA 1993', 193),
  ('PARK_STALL',     'Park stall / market site',             'parks', 130, 1,  false, false, 'LGA 1993', 194),
  ('PARK_WEDDING',   'Wedding / ceremony in a reserve',      'parks', 260, 1,  false, false, 'LGA 1993', 195),
  ('PARK_HIRE',      'Sportsground / reserve seasonal hire', 'parks', 900, 6,  false, false, 'LGA 1993', 196)
ON CONFLICT (code) DO NOTHING;

-- --- Link permit types to the fee schedule (single source of the amount + GL) -
UPDATE property.permit_type pt SET fee_id = f.id
  FROM property.fee f WHERE f.fee_code = CASE pt.code
    WHEN 'FOOD_BUSINESS'  THEN 'PERMIT_FOOD'
    WHEN 'OUTDOOR_DINING' THEN 'PERMIT_DINING'
    WHEN 'TREE_WORKS'     THEN 'PERMIT_TREE'
    WHEN 'SKIP_BIN'       THEN 'PERMIT_SKIP'
    WHEN 'BUSKING'        THEN 'PERMIT_BUSK'
    WHEN 'PT_PARK'        THEN 'PERMIT_PT'
    WHEN 'GROUP_FITNESS'  THEN 'PERMIT_FITNESS'
    WHEN 'FILMING'        THEN 'PERMIT_FILMING'
    WHEN 'PARK_PHOTO'     THEN 'PERMIT_FILMING'
    WHEN 'PARK_STALL'     THEN 'PERMIT_STALL'
    WHEN 'STREET_STALL'   THEN 'PERMIT_STALL'
  END
  AND pt.fee_id IS NULL;
