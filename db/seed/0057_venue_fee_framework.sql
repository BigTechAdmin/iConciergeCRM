-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file — the fee framework and the demo venues share one DO block, so it
--  cannot be split by line. The reference half is re-seeded, on its own, by
--  0083_venue_fee_framework_reference.sql.)
-- =============================================================================
-- 0057_venue_fee_framework.sql — the configurable venue fee framework, pre-seeded
-- with the iConcierge structure (Hire Fees, Sportsfields & Parks, Special Events,
-- Other Fees) plus a master sportsground with sub-fields to demonstrate the
-- hierarchy + fee inheritance. Idempotent.
-- =============================================================================
DO $$
DECLARE
  v_fy    uuid;
  v_master uuid; v_f1 uuid; v_f2 uuid;
  v_hall uuid; v_main uuid; v_supper uuid;
  v_appr boolean := NULL;
BEGIN
  IF EXISTS (SELECT 1 FROM property.venue_fee_section) THEN RETURN; END IF;
  SELECT id INTO v_fy FROM property.financial_year WHERE is_current LIMIT 1;

  INSERT INTO property.venue_fee_section (code, name, sort_order) VALUES
    ('HIRE',    'Hire Fees',                          10),
    ('SPORTS',  'Sportsfields and Parks Related Fees',20),
    ('SPECIAL', 'Special Events Fees',                30),
    ('OTHER',   'Other Fees',                         40)
  ON CONFLICT (code) DO NOTHING;

  INSERT INTO property.venue_fee_component (section_id, code, name, group_label, value_type, split_hours, sort_order)
  SELECT s.id, v.code, v.name, v.grp, v.vt, v.split, v.ord
  FROM (VALUES
    -- Hire Fees
    ('HIRE','HIRE_BOND',        'Bond',                'Applicable Fees','bond',      false, 10),
    ('HIRE','HIRE_APP_FEE',     'Application Fee',     'Applicable Fees','amount',    false, 20),
    ('HIRE','HIRE_NON_INSURED', 'Non Insured Hirer',  'Applicable Fees','amount',    false, 30),
    ('HIRE','HIRE_SUPERVISION', 'Supervision',        'Supervision Fees','amount',   true,  40),
    ('HIRE','HIRE_WEEKDAY',     'Weekday',             'Hire Fees',      'amount',    true,  50),
    ('HIRE','HIRE_SATURDAY',    'Saturday',            'Hire Fees',      'amount',    true,  60),
    ('HIRE','HIRE_SUNDAY',      'Sunday',              'Hire Fees',      'amount',    true,  70),
    -- Sportsfields & Parks
    ('SPORTS','SPORTS_CANTEEN',      'Canteen',                NULL,'amount', false, 10),
    ('SPORTS','SPORTS_CHANGE_BOOK',  'Change of Regular Booking',NULL,'amount', false, 20),
    ('SPORTS','SPORTS_LIGHTING',     'Lighting',               NULL,'amount', false, 30),
    ('SPORTS','SPORTS_LINEMARK',     'Line Marking',           NULL,'amount', false, 40),
    ('SPORTS','SPORTS_PAVILION',     'Pavilion',               NULL,'amount', false, 50),
    ('SPORTS','SPORTS_STORE',        'Store / Change Room',    NULL,'amount', false, 60),
    -- Special Events
    ('SPECIAL','SPECIAL_UP30',      'Up to 30 People',   'Special Event Hire','amount', false, 10),
    ('SPECIAL','SPECIAL_UP250',     'Up to 250 People',  'Special Event Hire','amount', false, 20),
    ('SPECIAL','SPECIAL_250PLUS',   'For 250+ People',   'Special Event Hire','amount', false, 30),
    ('SPECIAL','SPECIAL_BOND250',   'Bond for 250+ People','Special Event Hire','bond', false, 40),
    ('SPECIAL','SPECIAL_AMUSEMENT', 'Amusement Devices', 'Park Event Casual Hire','amount', false, 50),
    ('SPECIAL','SPECIAL_STALLS',    'Stalls or Coffee Carts','Park Event Casual Hire','amount', false, 60),
    ('SPECIAL','SPECIAL_FOODTRUCKS','Food Trucks',       'Park Event Casual Hire','amount', false, 70),
    ('SPECIAL','SPECIAL_MARQUEE_COM','Marquee Commercial','Park Event Casual Hire','amount', false, 80),
    ('SPECIAL','SPECIAL_MARQUEE_COMM','Marquee Community','Park Event Casual Hire','amount', false, 90),
    ('SPECIAL','SPECIAL_STAGE_COM', 'Stage Commercial',  'Park Event Casual Hire','amount', false, 100),
    ('SPECIAL','SPECIAL_STAGE_COMM','Stage Community',    'Park Event Casual Hire','amount', false, 110),
    -- Other Fees
    ('OTHER','OTHER_AMEND',     'Booking Amendment',           NULL,'amount',     false, 10),
    ('OTHER','OTHER_CLEANING',  'Cleaning',                    NULL,'amount',     false, 20),
    ('OTHER','OTHER_FIRE',      'False Fire Brigade Callout Fee',NULL,'amount',   false, 30),
    ('OTHER','OTHER_KEY',       'Key Replacement',             NULL,'amount',     false, 40),
    ('OTHER','OTHER_STAFF',     'Staff Callout',               NULL,'amount',     false, 50),
    ('OTHER','OTHER_WASTE',     'Waste Removal',               NULL,'amount',     false, 60),
    ('OTHER','OTHER_CANCEL_48', 'Cancellation Percentage 48 Hours',NULL,'percentage', false, 70),
    ('OTHER','OTHER_CANCEL_14', 'Cancellation Percentage 14 Days', NULL,'percentage', false, 80),
    ('OTHER','OTHER_DISCOUNT',  'Percentage Discount',         NULL,'percentage', false, 90)
  ) AS v(sec, code, name, grp, vt, split, ord)
  JOIN property.venue_fee_section s ON s.code = v.sec
  ON CONFLICT (code) DO NOTHING;

  -- requires_approval: NULL where the schema allows it. NULL means "inherit the
  -- council-wide setting" (migration 0284), and that setting ships as pay-now,
  -- so a resident books a hall in the demonstration data and pays for it in the
  -- same sitting. A council that wants the other process sets it once under
  -- Venues & Fields > Settings, or on one venue in that venue's own editor.
  --
  -- It is computed rather than written literally because this seed also runs
  -- against the schema of a council that has NOT yet taken migration 0284,
  -- where the column is still NOT NULL (the permits suite builds exactly that
  -- state to prove an upgrade works). There, true is the only legal value, and
  -- 0284 converts it to NULL when the council does upgrade.
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema='property' AND table_name='venue'
                AND column_name='requires_approval' AND is_nullable='NO') THEN
    v_appr := true;
  END IF;

  -- A master sportsground with two sub-fields to show the hierarchy + inheritance.
  INSERT INTO property.venue (code, name, description, location_text, facility_type, is_bookable, category, tags, amenities, requires_approval, is_active, sort_order)
  VALUES ('VEN_RIVERSIDE', 'Riverside Sportsground', 'Multi-field sporting complex on the river flats.', 'River Ave, Armidale', 'Sportsground', false, 'Sportsground', 'Football,Cricket,Athletics', '["restroom","parking","disabled","kiosk"]'::jsonb, v_appr, true, 30)
  RETURNING id INTO v_master;
  INSERT INTO property.venue (code, name, facility_type, parent_id, is_bookable, category, capacity, requires_approval, is_active, sort_order)
  VALUES ('VEN_RIVERSIDE_F1', 'Riverside — Field 1', 'Field', v_master, true, 'Field', 500, v_appr, true, 31) RETURNING id INTO v_f1;
  INSERT INTO property.venue (code, name, facility_type, parent_id, is_bookable, category, capacity, requires_approval, is_active, sort_order)
  VALUES ('VEN_RIVERSIDE_F2', 'Riverside — Field 2', 'Field', v_master, true, 'Field', 300, v_appr, true, 32) RETURNING id INTO v_f2;

  -- A hall bookable as a WHOLE, or as individual rooms — booking the whole ties up the rooms and vice-versa.
  INSERT INTO property.venue (code, name, facility_type, is_bookable, category, capacity, requires_approval, is_active, sort_order, amenities)
  VALUES ('VEN_MEMORIAL', 'Memorial Hall', 'Hall', true, 'Hall', 250, v_appr, true, 40, '["kitchen","restroom","tables","chairs","aircon","disabled"]'::jsonb) RETURNING id INTO v_hall;
  INSERT INTO property.venue (code, name, facility_type, parent_id, is_bookable, category, capacity, requires_approval, is_active, sort_order)
  VALUES ('VEN_MEMORIAL_MAIN', 'Memorial Hall — Main Room', 'Room', v_hall, true, 'Room', 180, v_appr, true, 41) RETURNING id INTO v_main;
  INSERT INTO property.venue (code, name, facility_type, parent_id, is_bookable, category, capacity, requires_approval, is_active, sort_order)
  VALUES ('VEN_MEMORIAL_SUPPER', 'Memorial Hall — Supper Room', 'Room', v_hall, true, 'Room', 70, v_appr, true, 42) RETURNING id INTO v_supper;

  -- Operating hours on the master + Field 1 (Field 2 deliberately left blank → "incomplete hours").
  INSERT INTO property.venue_hours (venue_id, day_of_week, open_time, close_time)
  SELECT vid, d, '08:00', '20:00' FROM (SELECT v_master AS vid UNION ALL SELECT v_f1) x, generate_series(0,4) d
  ON CONFLICT DO NOTHING;

  -- Master-level Hire fees for the current FY (Fields inherit these unless overridden).
  IF v_fy IS NOT NULL THEN
    INSERT INTO property.venue_fee_value (venue_id, financial_year_id, component_id, amount, amount_after)
    SELECT v_master, v_fy, c.id, v.amt, v.aft
    FROM (VALUES
      ('HIRE_BOND', 250.00, NULL), ('HIRE_APP_FEE', 70.35, NULL),
      ('HIRE_WEEKDAY', 29.19, 47.25), ('HIRE_SATURDAY', 47.25, 47.25), ('HIRE_SUNDAY', 0.00, 0.00),
      ('SPORTS_LIGHTING', 20.00, NULL), ('SPORTS_LINEMARK', 55.00, NULL)
    ) AS v(code, amt, aft)
    JOIN property.venue_fee_component c ON c.code = v.code
    ON CONFLICT DO NOTHING;
    -- Field 1 charges a premium weekday rate (overrides the master); Field 2 inherits.
    INSERT INTO property.venue_fee_value (venue_id, financial_year_id, component_id, amount, amount_after)
    SELECT v_f1, v_fy, c.id, 35.00, 55.00 FROM property.venue_fee_component c WHERE c.code = 'HIRE_WEEKDAY'
    ON CONFLICT DO NOTHING;
  END IF;

  -- Map coordinates for the seeded venues (so the map has pins out of the box).
  UPDATE property.venue SET latitude=-30.5126, longitude=151.6655 WHERE code='VEN_TOWNHALL'  AND latitude IS NULL;
  UPDATE property.venue SET latitude=-30.5140, longitude=151.6702 WHERE code='VEN_MEETING'   AND latitude IS NULL;
  UPDATE property.venue SET latitude=-30.5069, longitude=151.6580 WHERE code='VEN_RIVERSIDE'  AND latitude IS NULL;
  UPDATE property.venue SET latitude=-30.5190, longitude=151.6600 WHERE code='VEN_MEMORIAL'   AND latitude IS NULL;
END $$;
-- @demo-end
