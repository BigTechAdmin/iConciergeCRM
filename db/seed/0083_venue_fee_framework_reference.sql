-- =============================================================================
-- 0083_venue_fee_framework_reference.sql
--
-- The venue fee FRAMEWORK — the fee sections and the components inside them —
-- as reference data that every install needs, demonstration or not.
--
-- WHY THIS FILE EXISTS AT ALL (it is a copy of half of 0057)
-- 0057_venue_fee_framework.sql builds the framework and the demonstration
-- venues (Riverside Sportsground, the Town Hall, their fee values) inside ONE
-- `DO $$ … END $$;` block. A single block is a single statement: the clean-install
-- profile strips demonstration data by LINE, and there is no line at which that
-- block can be cut without leaving a dollar-quoted body that Postgres cannot
-- parse. So 0057 is marked demonstration data in full, and the reference half is
-- re-stated here, on its own, in plain statements that need no block.
--
-- Rather than edit an already-released seed (the rule in RELEASE.md), this is a
-- new numbered seed that runs AFTER 0057. On a demonstration install 0057 has
-- already inserted these rows and every statement here conflicts to nothing; on
-- a clean install 0057 contributed nothing and this file is what puts the fee
-- framework in place. Either way the result is the same rows.
--
-- The framework is genuinely reference data: the sections and components are the
-- SHAPE of a venue fee schedule (bond, application fee, weekday/Saturday/Sunday
-- hire, supervision, cleaning, cancellation percentages). The AMOUNTS — which a
-- council adopts each year — live in property.venue_fee_value against a venue,
-- and none of those are seeded here.
--
-- Idempotent: every insert conflicts to nothing on re-run.
-- =============================================================================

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
