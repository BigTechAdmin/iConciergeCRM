-- =============================================================================
-- 0045_permits.sql  —  default permit-type catalogue + a couple of demo permits.
--
-- A broad, realistic set of the permits/approvals a NSW council issues, grouped
-- by category. Councils edit these under Permits → Configure permit types.
-- Idempotent (keyed by code).
-- =============================================================================

INSERT INTO property.permit_type (code, name, category, default_fee, term_months, requires_inspection, requires_property, statutory_reference, sort_order) VALUES
  -- Roads, footpaths & public land
  ('ROAD_OPENING',   'Road / footpath opening (restoration)', 'roads', 380, 3,  true,  false, 's138 Roads Act 1993', 10),
  ('WORKS_ZONE',     'Works zone / construction zone',        'roads', 650, 6,  false, false, 's138 Roads Act 1993', 11),
  ('HOARDING',       'Hoarding / gantry / scaffold on footpath','roads',420, 6,  true,  false, 's138 Roads Act 1993', 12),
  ('SKIP_BIN',       'Skip bin / waste container placement',  'roads', 90,  1,  false, false, 's138 Roads Act 1993', 13),
  ('ROAD_CLOSURE',   'Temporary road closure',                'roads', 300, 1,  false, false, 's116 Roads Act 1993', 14),
  ('VEHICLE_CROSS',  'Vehicle crossing / driveway',           'roads', 250, null,true,  true,  's138 Roads Act 1993', 15),
  ('OUTDOOR_DINING', 'Footpath / outdoor dining',             'trade', 520, 12, true,  true,  's125 Roads Act 1993', 16),
  ('FOOTPATH_TRADE', 'Footpath trading / A-frame / goods display','trade',180,12, false, true,  's125 Roads Act 1993', 17),
  ('MOBILE_VENDING', 'Mobile food vending / ice-cream van',   'trade', 300, 12, true,  false, 'LGA 1993', 18),
  ('STREET_STALL',   'Street stall / charity collection',     'trade', 0,   1,  false, false, 'LGA 1993', 19),
  -- Health, food & public premises
  ('FOOD_BUSINESS',  'Food business registration',            'health',350, 12, true,  true,  'Food Act 2003', 30),
  ('FOOD_TEMP',      'Temporary food stall',                  'health',95,  1,  false, false, 'Food Act 2003', 31),
  ('SKIN_PEN',       'Skin penetration premises',             'health',280, 12, true,  true,  'Public Health Act 2010', 32),
  ('PUBLIC_POOL',    'Public swimming pool / spa',            'health',330, 12, true,  true,  'Public Health Act 2010', 33),
  ('COOLING_TOWER',  'Cooling tower / warm-water system',     'health',260, 12, true,  true,  'Public Health Act 2010', 34),
  ('CARAVAN_PARK',   'Caravan park / camping ground approval','health',900, 36, true,  true,  's68 LGA 1993', 35),
  ('BOARDING_HOUSE', 'Boarding house / shared accommodation', 'health',600, 36, true,  true,  'Boarding Houses Act 2012', 36),
  ('MORTUARY',       'Mortuary premises',                     'health',420, 12, true,  true,  'Public Health Act 2010', 37),
  -- Environment, water & waste
  ('OSSM_INSTALL',   'On-site sewage management — install',   'environment',330, null, true, true, 's68 LGA 1993', 50),
  ('OSSM_OPERATE',   'On-site sewage management — operate',   'environment',95, 60,   true, true, 's68 LGA 1993', 51),
  ('STORMWATER',     'Stormwater / drainage connection',      'water', 210, null, true, true, 's68 LGA 1993', 52),
  ('WATER_CARTER',   'Water carter / standpipe access',       'water', 140, 12,  false,false,'LGA 1993', 53),
  ('TRADE_WASTE',    'Liquid trade-waste discharge',          'water', 260, 12,  true, true, 'LGA 1993', 54),
  ('TREE_WORKS',     'Tree removal / pruning permit',         'environment',120, 6, true, true, 'DCP / 10/50', 55),
  ('BURNING',        'Open burning / fire permit',            'environment',60, 1, false,false,'POEO Act 1997', 56),
  -- Building-related approvals (non-DA / s68)
  ('PLUMBING',       'Plumbing & drainage permit',            'building',240, null, true, true, 'Plumbing & Drainage Act 2011', 70),
  ('POOL_BARRIER',   'Swimming pool registration / barrier',  'building',150, null, true, true, 'Swimming Pools Act 1992', 71),
  ('DEMOLITION',     'Demolition permit',                     'building',380, 6,   true, true, 'EP&A Act 1979', 72),
  ('MANUF_HOME',     'Install a manufactured / moveable home','building',430, null, true, true, 's68 LGA 1993', 73),
  ('OCCUPY_ROAD_STRUCT','Structure over / under public road', 'building',540, 12,  true, false,'s138 Roads Act 1993', 74),
  -- Animals
  ('ANIMAL_REG',     'Companion animal registration',         'animals',75,  null, false,false,'Companion Animals Act 1998', 90),
  ('DANGEROUS_DOG',  'Dangerous / menacing dog declaration',  'animals',195, 12,  true, true, 'Companion Animals Act 1998', 91),
  ('MULTIPLE_ANIMAL','Multiple animals / kennel approval',    'animals',260, 12,  true, true, 's68 LGA 1993', 92),
  ('KEEP_LIVESTOCK', 'Keeping of livestock / poultry',        'animals',110, 12,  true, true, 's68 LGA 1993', 93),
  -- Parking & traffic
  ('RESIDENT_PARK',  'Resident parking permit',               'parking',55,  12,  false,true, 'LGA 1993', 110),
  ('MOBILITY_PARK',  'Mobility parking scheme permit',        'parking',0,   60,  false,false,'RMS scheme', 111),
  ('TEMP_PARK',      'Temporary / contractor parking permit', 'parking',80,  1,   false,false,'LGA 1993', 112),
  -- Events, filming & community
  ('PUBLIC_EVENT',   'Public event / assembly',               'events', 300, 1,   true, false,'LGA 1993', 130),
  ('FILMING',        'Filming permit',                        'events', 450, 1,   false,false,'Local Government Filming Protocol', 131),
  ('BUSKING',        'Busking / street performance',          'events', 40,  12,  false,false,'LGA 1993', 132),
  ('FIREWORKS',      'Fireworks / pyrotechnic display',       'events', 220, 1,   true, false,'Explosives Act 2003', 133),
  ('AMPLIFIED_NOISE','Amplified music / noise',               'events', 90,  1,   false,false,'POEO Act 1997', 134),
  -- Signage & advertising
  ('SIGNAGE',        'Advertising sign / banner',             'signage',160, 12,  false,true, 'EP&A / Roads Act', 150),
  ('BANNER_POLE',    'Community banner (light poles)',        'signage',110, 1,   false,false,'LGA 1993', 151),
  -- Cemetery
  ('BURIAL',         'Burial / interment permit',             'cemetery',1450,null,false,false,'Cemeteries & Crematoria Act 2013', 170),
  ('MEMORIAL',       'Memorial / monument permit',            'cemetery',380, null,true, false,'Cemeteries & Crematoria Act 2013', 171),
  ('EXHUMATION',     'Exhumation permit',                     'cemetery',720, 1,   true, false,'Public Health Regulation', 172)
ON CONFLICT (code) DO NOTHING;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- A couple of demo permits so the register isn't empty.
DO $$
DECLARE
  tFood uuid; tOutdoor uuid; tSkip uuid; pProp uuid; cust uuid; num text;
BEGIN
  IF EXISTS (SELECT 1 FROM property.permit) THEN RETURN; END IF;
  SELECT id INTO tFood    FROM property.permit_type WHERE code='FOOD_BUSINESS';
  SELECT id INTO tOutdoor FROM property.permit_type WHERE code='OUTDOOR_DINING';
  SELECT id INTO tSkip    FROM property.permit_type WHERE code='SKIP_BIN';
  SELECT id INTO pProp    FROM property.property ORDER BY created_at LIMIT 1;
  SELECT id INTO cust     FROM property.customer ORDER BY created_at LIMIT 1;

  num := meta.next_sequence_value('PERMIT_NUMBER');
  INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, property_id, description, location, lodged_date, decision_date, issued_date, start_date, expiry_date, fee_total)
    VALUES (num, tFood, 'active', cust, 'Rosewood Cafe Pty Ltd', pProp, 'Cafe — 40 seats, commercial kitchen', '12 Rosewood Ave Armidale', current_date - 40, current_date - 30, current_date - 30, current_date - 30, current_date + 335, 350);
  INSERT INTO property.permit_fee (permit_id, description, amount, is_paid, paid_date)
    SELECT id, 'Food business registration fee', 350, true, current_date - 30 FROM property.permit WHERE permit_number=num;
  INSERT INTO property.permit_condition (permit_id, condition_number, text)
    SELECT id, 1, 'Maintain a current Food Safety Supervisor certificate.' FROM property.permit WHERE permit_number=num;

  num := meta.next_sequence_value('PERMIT_NUMBER');
  INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_name, location, description, lodged_date, fee_total)
    VALUES (num, tOutdoor, 'lodged', 'High St Bistro', '200 Rusden St Armidale', 'Six tables, footpath dining zone A', current_date - 3, 520);
  INSERT INTO property.permit_fee (permit_id, description, amount)
    SELECT id, 'Outdoor dining annual fee', 520 FROM property.permit WHERE permit_number=num;

  num := meta.next_sequence_value('PERMIT_NUMBER');
  INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_name, location, description, lodged_date, decision_date, issued_date, start_date, expiry_date, fee_total)
    VALUES (num, tSkip, 'active', 'Armidale Skips', 'Marsh St Armidale', '4m skip on nature strip', current_date - 2, current_date - 2, current_date - 2, current_date - 2, current_date + 28, 90);
END $$;

-- @demo-end

-- Per-type custom fields — e.g. a Busking permit collects a "Performance Type"
-- (mirrors iConciergeCRM). Values save onto each permit's custom_data.
INSERT INTO property.permit_type_field (permit_type_id, code, label, field_type, options, required, help_text, sort_order)
SELECT t.id, v.code, v.label, v.ftype, v.opts::jsonb, v.req, v.help, v.ord
FROM (VALUES
  /* WRITTEN TO THE APPLICANT, not about them. These hints read "What the busker
     will perform" and "Tick if the act uses amplified sound", which is an officer
     being told about a third party. Fair enough while every permit was lodged at
     a counter; these fields are put to the resident in the app, so they are in
     the second person now like the rest of the form.
     AND `preferred_location` IS GONE. Migration 0281 gave the type its own place
     question ("Where you would like to perform" / "The street or public place you
     have in mind"), so a busker was asked where they intended to perform twice,
     in two different sets of words, one of them optional. Two questions with one
     answer is worse than either alone, because an applicant cannot tell whether
     the difference is meant. Seed 0131 removes it from an install that already
     has it, and only where nobody has answered it. */
  ('BUSKING', 'performance_type', 'Performance type', 'select',
     '["Singing","Musical instrument","Circus skills","Magic","Dance","Other"]', true, 'What you will perform', 10),
  ('BUSKING', 'amplification', 'Uses amplification', 'checkbox', '[]', false, 'Tick if your act uses amplified sound', 20),
  ('PUBLIC_EVENT', 'expected_attendance', 'Expected attendance', 'number', '[]', true, 'Estimated number of attendees', 10),
  ('PUBLIC_EVENT', 'event_date', 'Event date', 'date', '[]', true, '', 20),
  ('FILMING', 'crew_size', 'Crew size', 'number', '[]', false, '', 10)
) AS v(tcode, code, label, ftype, opts, req, help, ord)
JOIN property.permit_type t ON t.code = v.tcode
WHERE NOT EXISTS (SELECT 1 FROM property.permit_type_field x WHERE x.permit_type_id=t.id AND x.code=v.code);
