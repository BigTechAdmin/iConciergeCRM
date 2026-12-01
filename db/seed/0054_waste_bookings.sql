-- =============================================================================
-- 0054_waste_bookings.sql — demo waste booking types (with custom fields), an
-- A–Z disposal guide and upcoming collection slots so the module shows real
-- content out of the box. Idempotent (seeds once, keyed by "no type exists").
-- =============================================================================
DO $$
DECLARE
  v_bulky uuid;
  v_mattress uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM property.waste_booking_type) THEN RETURN; END IF;

  INSERT INTO property.waste_booking_type (code, name, description, synonyms, free_per_year, over_limit_fee, over_limit_fee_taxable, lead_days, max_items, iwasteless_enabled, sort_order)
  VALUES ('WT_BULKY', 'Bulky / hard waste collection', 'Kerbside collection of large household items — furniture, whitegoods, mattresses.',
          'bulky,hard waste,kerbside,furniture,couch,sofa,mattress,fridge,washing machine,whitegoods,large item', 2, 45.00, false, 3, 10, true, 10)
  RETURNING id INTO v_bulky;

  INSERT INTO property.waste_booking_type (code, name, description, synonyms, free_per_year, over_limit_fee, over_limit_fee_taxable, lead_days, max_items, iwasteless_enabled, sort_order)
  VALUES ('WT_MATTRESS', 'Mattress collection', 'Dedicated mattress recycling pickup.', 'mattress,bed,base,ensemble', 4, 30.00, false, 3, 4, true, 20)
  RETURNING id INTO v_mattress;

  -- Configurable custom fields on the bulky type.
  INSERT INTO property.waste_booking_type_field (type_id, seq, field_key, label, field_type, options, is_required, help_text, show_public) VALUES
    (v_bulky, 1, 'kerb_location', 'Where will items be placed?', 'select', 'Front kerb,Rear lane,Nature strip', true, 'Help the crew find your items.', true),
    (v_bulky, 2, 'access_notes', 'Access notes', 'textarea', NULL, false, 'Anything the crew should know (steep driveway, locked gate, etc.).', true);

  -- A–Z "which bin?" disposal guide.
  INSERT INTO property.waste_disposal_guide (item_name, synonyms, method, instructions, is_bookable, booking_type_id, sort_order) VALUES
    ('Fridge / freezer', 'fridge,freezer,whitegoods', 'Book a bulky collection', 'Whitegoods are collected as hard waste — book a bulky collection.', true, v_bulky, 10),
    ('Mattress', 'mattress,bed,ensemble', 'Book a mattress collection', 'Mattresses are recycled separately — book a mattress collection.', true, v_mattress, 20),
    ('Cardboard / paper', 'cardboard,paper,box,carton', 'Yellow recycling bin', 'Flatten boxes and place loose in the yellow-lid recycling bin.', false, NULL, 30),
    ('Glass bottles & jars', 'glass,bottle,jar', 'Yellow recycling bin', 'Empty and lids off, place in the yellow-lid recycling bin.', false, NULL, 40),
    ('Food scraps / garden', 'food,garden,green,organics,leaves', 'Green organics bin', 'Food and garden organics go in the green-lid bin.', false, NULL, 50),
    ('Batteries', 'battery,batteries,aa,aaa', 'Drop-off point', 'Household batteries are accepted free at the library and works depot — never the kerbside bins.', false, NULL, 60),
    ('Paint & chemicals', 'paint,chemical,solvent,hazardous', 'Drop-off point', 'Take to a Community Recycling Centre — do not place in any kerbside bin.', false, NULL, 70);

  -- Upcoming capacity-limited collection slots.
  INSERT INTO property.waste_collection_slot (slot_date, zone, type_id, capacity, notes) VALUES
    (current_date + 7,  'Zone 1 (North)', NULL, 25, 'Weekly north-side bulky run'),
    (current_date + 14, 'Zone 2 (South)', NULL, 25, 'Weekly south-side bulky run'),
    (current_date + 21, 'Zone 1 (North)', NULL, 25, NULL);
END $$;
