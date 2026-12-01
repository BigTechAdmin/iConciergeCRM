-- =============================================================================
-- 0029_service_requests.sql  —  Service Requests / CRM sample data.
--
-- Seeds the workflow states, a standard workflow, the organisation tree, action
-- groups, vendors, a broad NSW-council request catalogue (categories + types
-- with SLA/routing), and a spread of demo requests linked to seeded customers
-- and properties so the dashboard, kanban and reports show real numbers.
-- Idempotent — keyed by code.
-- =============================================================================

-- --- Statuses (kanban lanes: received | investigation | actioned | finalised)
INSERT INTO property.sr_status (code, name, stage, is_open, is_final, color, sort_order) VALUES
  ('received',      'Received',            'received',      true,  false, '#3b82f6', 10),
  ('investigation', 'Under Investigation', 'investigation', true,  false, '#f59e0b', 20),
  ('actioned',      'Being Actioned',      'actioned',      true,  false, '#8b5cf6', 30),
  ('on_hold',       'On Hold',             'actioned',      true,  false, '#9ca3af', 40),
  ('finalised',     'Finalised',           'finalised',     false, true,  '#16a34a', 50),
  ('closed',        'Closed',              'finalised',     false, true,  '#6b7280', 60)
ON CONFLICT (code) DO NOTHING;

-- --- Standard workflow -------------------------------------------------------
INSERT INTO property.sr_workflow (code, name, is_default) VALUES
  ('standard', 'Standard Request Workflow', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.sr_workflow_step (workflow_id, seq, status_id, name, sla_hours, is_terminal)
SELECT w.id, v.seq, s.id, v.name, v.sla, v.terminal
  FROM (VALUES
    (1, 'received',      'Logged & acknowledged',       24::numeric, false),
    (2, 'investigation', 'Assessed / investigated',     72::numeric, false),
    (3, 'actioned',      'Works / action underway',     120::numeric, false),
    (4, 'finalised',     'Resolved & finalised',        0::numeric,  true)
  ) AS v(seq, status_code, name, sla, terminal)
  JOIN property.sr_workflow w ON w.code='standard'
  JOIN property.sr_status s ON s.code = v.status_code
ON CONFLICT (workflow_id, seq) DO NOTHING;

-- --- Organisation tree (division → department) -------------------------------
INSERT INTO property.sr_org_unit (code, name, kind, sort_order) VALUES
  ('DIV_DIC',  'Digital, Information and Customer', 'division', 10),
  ('DIV_CITY', 'City Services',                    'division', 20),
  ('DIV_CORP', 'Corporate Services',               'division', 30),
  ('DIV_GM',   'General Manager',                  'division', 40)
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.sr_org_unit (code, name, kind, parent_id, sort_order)
SELECT v.code, v.name, 'department', p.id, v.so FROM (VALUES
  ('DEP_CUSTOMER', 'Customer Experience', 'DIV_DIC',  10),
  ('DEP_RANGERS',  'Rangers & Compliance', 'DIV_CITY', 20),
  ('DEP_WORKS',    'Works & Operations',   'DIV_CITY', 30),
  ('DEP_HEALTH',   'Health & Building',    'DIV_CITY', 40),
  ('DEP_ENV',      'Environment & Waste',  'DIV_CITY', 50),
  ('DEP_GOV',      'Governance',           'DIV_CORP', 60)
) AS v(code, name, parent_code, so)
JOIN property.sr_org_unit p ON p.code = v.parent_code
ON CONFLICT (code) DO NOTHING;

-- --- Action groups (routing targets) -----------------------------------------
INSERT INTO property.sr_action_group (code, name, email, org_unit_id, sort_order)
SELECT v.code, v.name, v.email, ou.id, v.so FROM (VALUES
  ('RANGERS',  'Rangers',            'rangers@council.example',   'DEP_RANGERS', 10),
  ('WORKS',    'Works Depot',        'works@council.example',     'DEP_WORKS',   20),
  ('HEALTH',   'Health & Building',  'health@council.example',    'DEP_HEALTH',  30),
  ('ENV',      'Environment',        'environment@council.example','DEP_ENV',    40),
  ('WASTE',    'Waste Services',     'waste@council.example',     'DEP_ENV',     50),
  ('CUSTOMER', 'Customer Service',   'customer@council.example',  'DEP_CUSTOMER',60)
) AS v(code, name, email, ou_code, so)
JOIN property.sr_org_unit ou ON ou.code = v.ou_code
ON CONFLICT (code) DO NOTHING;

-- --- Third-party vendors ------------------------------------------------------
INSERT INTO property.sr_vendor (code, name, email, sort_order) VALUES
  ('CLEANAWAY', 'Cleanaway',           'ops@cleanaway.example', 10),
  ('SUEZ',      'SUEZ Recycling',      'ops@suez.example',      20),
  ('TREECO',    'TreeCo Arborists',    'jobs@treeco.example',   30)
ON CONFLICT (code) DO NOTHING;

-- --- Categories --------------------------------------------------------------
INSERT INTO property.sr_category (code, name, sort_order) VALUES
  ('PARKING',   'Parking, Abandoned Vehicles', 10),
  ('ANIMALS',   'Animals',                     20),
  ('ENVHEALTH', 'Environmental Health',        30),
  ('BUILDING',  'Building & Development',       40),
  ('ROADS',     'Roads & Footpaths',           50),
  ('WASTE',     'Waste & Bins',                60),
  ('TREES',     'Trees & Vegetation',          70),
  ('DRAINAGE',  'Drainage & Stormwater',       80),
  ('PARKS',     'Parks & Reserves',            90),
  ('WATERWAYS', 'Waterways & Pollution',       100),
  ('GENERAL',   'General Enquiry',             110)
ON CONFLICT (code) DO NOTHING;

-- --- Request types (catalogue) ----------------------------------------------
-- sla_minutes = business-days target expressed in minutes (days * 24 * 60).
--
-- NOTE: the SYNONYMS below are the original list and several of them were bad —
-- BIN_REPAIR's bare "Broken" sent "broken streetlight" to Bin - Repair or
-- Replace. db/seed/0093 states the corrected synonyms for these rows (and adds
-- the ten types this catalogue was missing, street lighting among them). It is
-- kept there rather than edited here so that an install seeded before that fix
-- is corrected too; 0093 is the file to change if a synonym needs adjusting.
INSERT INTO property.sr_request_type (code, category_id, name, public_description, synonyms, sla_minutes, response_minutes, action_group_id, org_unit_id, is_possible_hazard, is_possible_claim, sort_order)
SELECT v.code, c.id, v.name, v.descr, v.syn, v.days*24*60, v.resp*60, ag.id, ag.org_unit_id, v.hazard, v.claim, v.so
FROM (VALUES
  -- code, category, name, description, synonyms, days, response_hrs, action_group, hazard, claim, sort
  ('ABANDONED_VEH', 'PARKING', 'Abandoned Vehicles', 'Report a vehicle that appears abandoned on a road or reserve.', 'Abandoned, Vehicle, Car', 3, 4, 'RANGERS', false, false, 10),
  ('ILLEGAL_PARK',  'PARKING', 'Illegal Parking', 'Report a vehicle parked illegally.', 'Parking, Fine, Car', 1, 2, 'RANGERS', false, false, 20),
  ('DOG_BARKING',   'ANIMALS', 'Dog Barking', 'Report a persistently barking dog.', 'Dog, Barking, Noise, Nuisance', 5, 8, 'RANGERS', false, false, 30),
  ('DOG_ATTACK',    'ANIMALS', 'Dog Attack / Menacing', 'Report a dog attack or a menacing/dangerous dog.', 'Dog, Attack, Bite, Dangerous', 1, 1, 'RANGERS', true, true, 40),
  ('STRAY_ANIMAL',  'ANIMALS', 'Stray / Roaming Animal', 'Report a stray or roaming animal.', 'Stray, Dog, Cat, Roaming', 2, 4, 'RANGERS', false, false, 50),
  ('BEES_COUNCIL',  'ANIMALS', 'Bees on Council Land', 'Report a bee swarm on council land.', 'Bees, Swarm, Wasp', 4, 8, 'ENV', true, false, 60),
  ('AIR_POLL_COM',  'ENVHEALTH', 'Air Pollution - industry/ commercial', 'Report air pollution from an industrial or commercial premises.', 'Air, Smoke, Odour, Pollution', 5, 8, 'HEALTH', true, false, 70),
  ('AIR_POLL_RES',  'ENVHEALTH', 'Air Pollution - residential', 'Report air pollution from a residential premises.', 'Air, Smoke, Odour, Backyard', 5, 8, 'HEALTH', true, false, 80),
  ('ASBESTOS',      'ENVHEALTH', 'Asbestos Complaint', 'Report suspected unsafe handling or dumping of asbestos.', 'Asbestos, Dumping, Hazard', 2, 4, 'HEALTH', true, true, 90),
  ('NOISE_COM',     'ENVHEALTH', 'Noise Pollution - industry/ commercial', 'Report noise from an industrial or commercial premises.', 'Noise, Loud, Music, Machinery', 5, 8, 'HEALTH', false, false, 100),
  ('NOISE_RES',     'ENVHEALTH', 'Noise Pollution - residential', 'Report noise from a residential premises.', 'Noise, Party, Loud, Neighbour', 5, 8, 'HEALTH', false, false, 110),
  ('NOXIOUS_WEEDS', 'ENVHEALTH', 'Biosecurity/ Noxious Weeds', 'Report noxious weeds requiring removal and treatment.', 'Weeds, Noxious, Biosecurity, Purple', 14, 24, 'ENV', false, false, 120),
  ('WATER_POLL',    'WATERWAYS', 'Waterways Pollution', 'Report pollution of a creek, drain or waterway.', 'Water, Creek, Pollution, Spill', 2, 4, 'ENV', true, false, 130),
  ('STORMWATER',    'DRAINAGE', 'Stormwater Run-Off (General)', 'Report a stormwater run-off or drainage concern.', 'Stormwater, Drain, Flood, Runoff', 7, 24, 'WORKS', false, false, 140),
  ('POTHOLE',       'ROADS', 'Roads Maintenance-Pothole/Road surface repair', 'Report a pothole or damaged road surface.', 'Pothole, Road, Surface, Repair', 5, 24, 'WORKS', true, true, 150),
  ('FOOTPATH',      'ROADS', 'Footpath Maintenance', 'Report a damaged or unsafe footpath.', 'Footpath, Trip, Path, Repair', 10, 24, 'WORKS', true, true, 160),
  ('BUS_SHELTER',   'ROADS', 'Bus Shelter Maintenance', 'Report a damaged bus shelter.', 'Bus, Shelter, Seat', 31, 48, 'WORKS', false, false, 170),
  ('CARPARK_MAINT', 'ROADS', 'Carpark Maintenance', 'Report a maintenance issue in a council carpark.', 'Carpark, Parking, Line-marking', 17, 48, 'WORKS', false, false, 180),
  ('BIKEWAY',       'ROADS', 'Bikeway Maintenance', 'Report a maintenance issue on a bikeway or shared path.', 'Bike, Cycle, Path', 31, 48, 'WORKS', false, false, 190),
  ('ILLEGAL_BUILD', 'BUILDING', 'Illegal Building Work/Non compliance or Unauthorised Development', 'Report suspected illegal building work or unauthorised development.', 'Illegal, Building, DA, Unauthorised', 10, 24, 'HEALTH', false, false, 200),
  ('ILLEGAL_USE',   'BUILDING', 'Illegal Business/Unlawful Use of Premises', 'Report an unlawful use of premises.', 'Illegal, Business, Use, Premises', 10, 24, 'HEALTH', false, false, 210),
  ('BIN_NEW',       'WASTE', 'Bin - Additional or New', 'Request an additional or new waste bin.', 'Bin, Waste, New, Additional', 5, 24, 'WASTE', false, false, 220),
  ('BIN_REPAIR',    'WASTE', 'Bin - Repair or Replace', 'Report a damaged or missing waste bin.', 'Bin, Broken, Missing, Repair', 5, 24, 'WASTE', false, false, 230),
  ('MISSED_BIN',    'WASTE', 'Missed Bin Collection', 'Report a missed bin collection.', 'Missed, Bin, Collection, Garbage', 2, 8, 'WASTE', false, false, 240),
  ('ILLEGAL_DUMP',  'WASTE', 'Illegal Dumping', 'Report illegally dumped rubbish.', 'Dumping, Rubbish, Waste, Illegal', 5, 24, 'ENV', true, false, 250),
  ('TREE_MAINT',    'TREES', 'Tree Maintenance / Pruning', 'Request maintenance or pruning of a council tree.', 'Tree, Prune, Branch, Overhang', 20, 48, 'ENV', false, false, 260),
  ('TREE_ILLEGAL',  'TREES', 'Illegal Tree Removal/Vandalism', 'Report illegal tree removal or vandalism.', 'Tree, Illegal, Removal, Vandalism', 10, 24, 'ENV', false, false, 270),
  ('PARK_MAINT',    'PARKS', 'Park / Reserve Maintenance', 'Report a maintenance issue in a park or reserve.', 'Park, Reserve, Playground, Grass', 14, 48, 'WORKS', false, false, 280),
  ('GRAFFITI',      'PARKS', 'Graffiti Removal', 'Report graffiti on council property.', 'Graffiti, Vandalism, Tag', 7, 24, 'WORKS', false, false, 290),
  ('GENERAL_ENQ',   'GENERAL', 'General Enquiry', 'A general enquiry that does not fit another category.', 'General, Enquiry, Question', 5, 24, 'CUSTOMER', false, false, 300)
) AS v(code, cat_code, name, descr, syn, days, resp, ag_code, hazard, claim, so)
JOIN property.sr_category c ON c.code = v.cat_code
JOIN property.sr_action_group ag ON ag.code = v.ag_code
ON CONFLICT (code) DO NOTHING;

-- Point every request type at the standard workflow and give it a responsible email.
UPDATE property.sr_request_type t
   SET workflow_id = (SELECT id FROM property.sr_workflow WHERE code='standard'),
       responsible_email = COALESCE(t.responsible_email, (SELECT email FROM property.sr_action_group ag WHERE ag.id = t.action_group_id))
 WHERE t.workflow_id IS NULL;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- --- Demo requests -----------------------------------------------------------
-- Link a spread of requests to seeded properties and their owner customer, across
-- statuses and types, with SLA-derived due dates (some overdue, some finalised,
-- some rated), so the dashboard/kanban/reports are populated.
WITH nums AS (SELECT gs AS rn FROM generate_series(1, 40) gs),
props AS (
  SELECT id, formatted_address, row_number() OVER (ORDER BY property_number) AS pn, count(*) OVER () AS pc
    FROM property.property
),
custs AS (
  SELECT id, row_number() OVER (ORDER BY created_at, id) AS cn, count(*) OVER () AS cc
    FROM property.customer
),
types AS (
  SELECT id, name, category_id, sla_minutes, action_group_id, org_unit_id, is_possible_hazard, is_possible_claim,
         row_number() OVER (ORDER BY sort_order) AS tn, count(*) OVER () AS tc
    FROM property.sr_request_type
),
-- ---------------------------------------------------------------------------
-- Picking a type, a property and a customer for each of the 40 demo requests.
--
-- This used to be a plain `(rn - 1) % count` on all three axes, and it made
-- rows 1031–1040 BYTE-IDENTICAL to 1001–1010 — same type, same property, same
-- description, same date, same status. Ten properties and thirty request types
-- (thirty is what exists when this file runs; later seeds take the catalogue to
-- forty-two) have a combined period of thirty, and the received date was
-- `rn % 30` on top of that, so every axis rolled over together and the last
-- quarter of the demo data was a photocopy of the first. It is plainly visible
-- on the resident's own list as consecutive identical cards in the flagship
-- module, and to anyone being shown a demo it looks exactly like a
-- double-submit bug.
--
-- `+ (rn - 1) / count` is a lap counter: each time an axis wraps it also
-- advances by one, so its period becomes count² instead of count and no two of
-- the three can line up again inside forty rows. Deterministic, and — unlike a
-- hand-picked stride — it does not care what the counts actually are, which
-- matters because the catalogue has already grown once since this was written.
-- ---------------------------------------------------------------------------
picks AS (
  SELECT n.rn, pr.id AS property_id, pr.formatted_address, cu.id AS customer_id,
         t.id AS type_id, t.name AS type_name, t.category_id, t.sla_minutes, t.action_group_id, t.org_unit_id, t.is_possible_hazard, t.is_possible_claim
    FROM nums n
    CROSS JOIN LATERAL (SELECT (SELECT max(pc) FROM props) AS pc,
                               (SELECT max(cc) FROM custs) AS cc,
                               (SELECT max(tc) FROM types) AS tc) k
    JOIN props pr ON pr.pn = (((n.rn - 1) + (n.rn - 1) / k.pc) % k.pc) + 1
    JOIN custs cu ON cu.cn = (((n.rn - 1) + (n.rn - 1) / k.cc) % k.cc) + 1
    JOIN types t  ON t.tn  = (((n.rn - 1) + (n.rn - 1) / k.tc) % k.tc) + 1
   WHERE NOT EXISTS (SELECT 1 FROM property.service_request)   -- seed demo requests once only
)
INSERT INTO property.service_request
  (reference_number, category_id, type_id, customer_id, property_id, location_text, description,
   status_id, workflow_id, current_step_seq, org_unit_id, action_group_id, priority, lodged_by,
   received_date, due_date, finalised_date, is_possible_hazard, is_possible_claim, rating, rating_comment, rating_at)
SELECT
  (1000 + p.rn)::text,   -- deterministic demo refs (1001..1040); sequence bumped past them below
  p.category_id, p.type_id, p.customer_id, p.property_id, p.formatted_address,
  -- One line of provenance after the type and address. Every one of these fits
  -- any request type, so the catalogue can grow without the sentence going odd,
  -- and forty requests read as forty separate pieces of work rather than one
  -- sentence repeated — which is what a register full of identical descriptions
  -- reads as, however varied the underlying rows are.
  p.type_name || ' reported at ' || COALESCE(p.formatted_address,'the location') || '. '
    || (ARRAY[
         'Called through to the customer service centre.',
         'Lodged in the resident app with a photo attached.',
         'Reported at the counter; the resident asked to be called back.',
         'Emailed in by a neighbouring resident.',
         'Raised by the works crew while they were in the street.',
         'Second report about this location this month.',
         'Passed on by the after-hours answering service.',
         'Noted by a ranger on patrol.',
         'Reported by the property owner.',
         'Reported by a tenant at the address.',
         'Followed up after an earlier enquiry was closed.',
         'Logged from a written letter received in the post.',
         'Reported by a local business owner.',
         'Referred across from the depot.',
         'Raised at a councillor''s request.',
         'Reported by a member of the public passing the site.',
         'Confirmed on site before logging.',
         'Reported with a photo supplied by the resident.',
         'Reported by a school in the street.',
         'Escalated from a general enquiry.'
       ])[((p.rn - 1) % 20) + 1],
  st.id,
  (SELECT id FROM property.sr_workflow WHERE code='standard'),
  st.seq,
  p.org_unit_id, p.action_group_id,
  CASE WHEN p.is_possible_hazard THEN 'high' ELSE 'normal' END,
  CASE WHEN p.rn % 3 = 0 THEN 'customer' ELSE 'staff' END,
  -- 43 is prime and larger than the 40 rows, so `rn * 7 % 43` gives forty
  -- DISTINCT ages between 0 and 42 days. `rn % 30` gave rows 1 and 31 the same
  -- date, which was the last thing making the two halves indistinguishable.
  now() - (((p.rn * 7) % 43) || ' days')::interval,
  (now() - (((p.rn * 7) % 43) || ' days')::interval) + (p.sla_minutes || ' minutes')::interval,
  CASE WHEN st.is_final THEN now() - ((((p.rn * 7) % 43)/2) || ' days')::interval ELSE NULL END,
  p.is_possible_hazard, p.is_possible_claim,
  CASE WHEN st.is_final THEN 3 + (p.rn % 3) ELSE NULL END,
  CASE WHEN st.is_final THEN (ARRAY[
         'Thanks for resolving this.',
         'Sorted quickly, thank you.',
         'Good outcome — the crew let me know when they were done.',
         'Took a little while but it is fixed now.',
         'Very happy with how this was handled.'
       ])[((p.rn - 1) % 5) + 1] ELSE NULL END,
  CASE WHEN st.is_final THEN now() ELSE NULL END
FROM picks p
JOIN LATERAL (
  -- distribute across statuses/steps: mostly received, some investigation/actioned/finalised
  SELECT s.id, ws.seq, s.is_final
    FROM property.sr_status s
    JOIN property.sr_workflow_step ws ON ws.status_id = s.id AND ws.workflow_id = (SELECT id FROM property.sr_workflow WHERE code='standard')
   WHERE s.code = (ARRAY['received','received','received','investigation','actioned','finalised'])[(p.rn % 6) + 1]
   LIMIT 1
) st ON true
ON CONFLICT (reference_number) DO NOTHING;

-- Advance the reference sequence past the demo rows so new (API-created) requests
-- don't collide with the seeded 1001..1040 range.
UPDATE meta.sequence_generator
   SET next_value = GREATEST(next_value, (SELECT COALESCE(MAX(reference_number::int), 1000) + 1 FROM property.service_request WHERE reference_number ~ '^[0-9]+$'))
 WHERE code = 'SR_REFERENCE';

-- Seed a status-history opening row for each demo request (Received).
INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_at)
SELECT sr.id, NULL, (SELECT id FROM property.sr_status WHERE code='received'), 'Request logged', sr.received_date
  FROM property.service_request sr
 WHERE NOT EXISTS (SELECT 1 FROM property.sr_status_history h WHERE h.request_id = sr.id);

-- @demo-end
