-- =============================================================================
-- 0078 — Councillor Requests: the working catalogue
-- -----------------------------------------------------------------------------
-- Seed 0062 established the pattern with one worked example (Claim for
-- Reimbursement). This fills out the catalogue a councillor actually needs, and
-- makes the whole area usable from the councillor app.
--
-- Naming: the reference product labels every entry "<Subject>: Councillor
-- Request" — "Abandoned Vehicles: Councillor Request", "DAs: Councillor
-- Request:". Inside a screen already titled Councillor Requests that suffix is
-- noise on every line of a scrolling picker, so the names here are the plain
-- subject and the old-style label is kept in `synonyms`, where it still matches
-- a search. Anyone migrating from that product finds what they type.
--
-- Every type is kind='councillor', which by itself keeps it out of the ordinary
-- Service Requests catalogue and the resident portal. They are also left
-- is_public = false (the column default): that flag means "any resident may
-- lodge this online", which must never be true here. A councillor's authority
-- to lodge comes from their customer record being flagged as an elected member,
-- checked server-side on every councillor endpoint.
--
-- `customer_instructions` carries the guidance shown above the form, so
-- governance can reword it in the staff app without a release.
--
-- `location_mode` takes one of exactly three values — 'required', 'optional',
-- 'none' — and the types that concern a place are 'optional': the councillor
-- form offers a location field for them, and a request without one is still
-- accepted, because a councillor passing on a matter second-hand does not
-- always have the address to hand. These types previously read 'address', which
-- no reader in the system recognises, so it behaved as 'optional' while telling
-- the form nothing at all — and the form, told nothing, showed no location
-- field on the very types whose guidance asks for one. Migration 0186 repairs
-- stored values and constrains the column so a fourth mode fails at load.
--
-- Idempotent: every insert is keyed and guarded.
-- =============================================================================

-- --- The catalogue ----------------------------------------------------------
INSERT INTO property.sr_request_type
  (code, category_id, name, public_description, customer_instructions, synonyms, kind,
   sla_minutes, response_minutes, action_group_id, org_unit_id,
   is_possible_hazard, is_possible_claim, location_mode, sort_order)
SELECT v.code, c.id, v.name, v.public_description, v.instructions, v.synonyms, 'councillor',
       v.sla_days*24*60, v.response_days*24*60, ag.id, ag.org_unit_id,
       false, false, v.location_mode, v.sort_order
  FROM (VALUES
    ('CR_INFORMATION', 'Request for Information',
     'Ask a question of Council staff and receive a written answer.',
     'Councillors can submit questions or requests using this form. Please include any resident or property details if applicable — this allows Council staff to contact the resident directly and resolve the matter efficiently.',
     'Councillor Request For Information, Information, Question, CRFI', 10, 2, 'none', 10),
    ('CR_ABANDONED_VEHICLE', 'Abandoned Vehicles',
     'Report an abandoned vehicle raised with you by a resident.',
     'Use this form to refer an abandoned vehicle to Council. Include the vehicle''s location, and its registration and description if you have them.',
     'Abandoned Vehicles: Councillor Request, Car, Vehicle, Dumped', 10, 2, 'optional', 20),
    ('CR_CONSTRUCTION', 'Construction Issues',
     'Raise a construction, building site or noise matter.',
     'Use this form for construction and building-site matters — hours of work, noise, site management, damage to public land. Include the site address and, if you have it, the DA number.',
     'Construction Issues: Councillor Request, Building, Site, Noise', 10, 2, 'optional', 30),
    ('CR_DA', 'Development Applications',
     'Ask about the progress or detail of a development application.',
     'Use this form for questions about a development application. Include the DA number and the property address so staff can find the file quickly.',
     'DAs: Councillor Request, DA, Development Application, Planning', 10, 2, 'optional', 40),
    ('CR_ENVIRONMENT', 'Environmental',
     'Raise an environmental, tree or pollution matter.',
     'Use this form for environmental matters — trees, waterways, pollution, contaminated land. Include the location and what has been observed.',
     'Environmental: Councillor Request, Trees, Pollution, Waterway', 10, 2, 'optional', 50),
    ('CR_ROADS', 'Roads and Footpaths',
     'Raise a road, footpath, drainage or traffic matter.',
     'Use this form for roads, footpaths, kerbs, drainage and traffic matters. Include the location, and note anything that presents an immediate safety risk.',
     'Roads: Councillor Request, Footpath, Pothole, Traffic, Drainage', 10, 2, 'optional', 60),
    ('CR_WASTE', 'Waste and Cleansing',
     'Raise a waste collection, dumping or street-cleaning matter.',
     'Use this form for waste and cleansing matters — missed collections, illegal dumping, street sweeping, public bins. Include the location and the date it was observed.',
     'Waste: Councillor Request, Rubbish, Dumping, Bins, Cleansing', 10, 2, 'optional', 70),
    ('CR_PARKS', 'Parks and Open Space',
     'Raise a matter about a park, reserve or sportsground.',
     'Use this form for parks, reserves, playgrounds and sportsgrounds — maintenance, damage, bookings and amenity.',
     'Parks: Councillor Request, Reserve, Playground, Sportsground', 10, 2, 'optional', 80),
    ('CR_RATES', 'Rates and Property',
     'Ask about a rates, valuation or property matter on behalf of a resident.',
     'Use this form for rates and property questions raised with you by a resident. Include the property address, and the resident''s name and contact details so staff can deal with them directly.',
     'Rates: Councillor Request, Valuation, Property, Hardship', 10, 2, 'optional', 90),
    ('CR_BRIEFING', 'Briefing or Site Meeting',
     'Request a briefing, site meeting or written background on a matter.',
     'Use this form to request a briefing, a site meeting, or written background on a matter before a meeting. Say what you need and by when.',
     'Briefing, Site Meeting, Background, Councillor Request', 10, 2, 'none', 100)
  ) AS v(code, name, public_description, instructions, synonyms, sla_days, response_days, location_mode, sort_order)
  CROSS JOIN property.sr_category c
  JOIN property.sr_action_group ag ON ag.code = 'CUSTOMER'
 WHERE c.code = 'COUNCILLOR'
ON CONFLICT (code) DO NOTHING;

-- Workflow + responsible mailbox, matching the pattern 0062 established.
UPDATE property.sr_request_type t
   SET workflow_id = COALESCE(t.workflow_id, (SELECT id FROM property.sr_workflow WHERE code='standard')),
       responsible_email = COALESCE(t.responsible_email, 'governance@council.example')
 WHERE t.kind = 'councillor';

-- --- Intake questions -------------------------------------------------------
-- Every type asks for the detail of the matter, and every type offers the
-- resident-and-property block the guidance text asks for. In the reference
-- product those details were a sentence of instruction and a free-text box; as
-- real fields they arrive structured, so a staff member can contact the resident
-- without reading the request first.
--
-- show_public = true: these are rendered by the councillor app, which is what
-- "public" means for an intake field (asked outside the staff screens). The type
-- itself is not public, so no resident can reach them.
INSERT INTO property.sr_type_field (type_id, seq, field_key, label, field_type, is_required, help_text, show_public)
SELECT t.id, v.seq, v.field_key, v.label, v.field_type, v.is_required, v.help_text, true
  FROM property.sr_request_type t
  JOIN (VALUES
    (10, 'details',          'Please detail your request',   'textarea', true,  'What you would like Council to look at, answer or action.'),
    (20, 'resident_name',    'Resident name (if applicable)', 'text',    false, 'Who raised this with you, if anyone.'),
    (30, 'resident_contact', 'Resident phone or email',      'text',     false, 'So staff can contact them directly rather than through you.'),
    (40, 'resident_consent', 'The resident is happy to be contacted directly', 'checkbox', false, NULL),
    (50, 'needed_by',        'Needed by (if time-critical)', 'date',     false, 'Leave blank unless this is tied to a meeting or deadline.')
  ) AS v(seq, field_key, label, field_type, is_required, help_text) ON TRUE
 WHERE t.kind = 'councillor' AND t.code <> 'CR_REIMBURSE'
ON CONFLICT (type_id, field_key) DO NOTHING;

-- The DA and construction types also want the application number.
INSERT INTO property.sr_type_field (type_id, seq, field_key, label, field_type, is_required, help_text, show_public)
SELECT t.id, 15, 'da_number', 'DA / application number', 'text', false, 'If you have it — it lets staff find the file immediately.', true
  FROM property.sr_request_type t
 WHERE t.code IN ('CR_DA', 'CR_CONSTRUCTION')
ON CONFLICT (type_id, field_key) DO NOTHING;

-- The reimbursement claim from 0062 predates the councillor app: its fields were
-- marked staff-only because there was nowhere else to answer them. There is now.
UPDATE property.sr_type_field f
   SET show_public = true
  FROM property.sr_request_type t
 WHERE f.type_id = t.id AND t.code = 'CR_REIMBURSE' AND f.show_public = false;

UPDATE property.sr_request_type
   SET customer_instructions = COALESCE(customer_instructions,
       'Claim reimbursement of expenses under Council''s Payment of Expenses and Provision of Facilities Policy. Attach your receipts or statements before submitting.')
 WHERE code = 'CR_REIMBURSE';

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- --- A councillor to sign in as (demo) --------------------------------------
-- Councillor Requests are invisible without an account flagged as an elected
-- member, so the demo needs one — otherwise the feature cannot be seen at all
-- without first going into the staff app and ticking a box.
--
-- Same standing as the seeded staff sign-in: sample data for a demonstration
-- database. A council's real councillors are flagged by staff in Customer 360.
INSERT INTO property.customer (customer_number, full_name, email, phone, is_councillor)
SELECT 'CUST-CR-001', 'Cr Dana Whitfield', 'councillor@demo.nsw.gov.au', '0400 100 200', true
 WHERE NOT EXISTS (SELECT 1 FROM property.customer WHERE customer_number = 'CUST-CR-001');

UPDATE property.customer SET is_councillor = true WHERE customer_number = 'CUST-CR-001' AND is_councillor = false;

INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified)
SELECT c.id, 'councillor@demo.nsw.gov.au', crypt('councillor', gen_salt('bf', 10)), true
  FROM property.customer c
 WHERE c.customer_number = 'CUST-CR-001'
   AND NOT EXISTS (SELECT 1 FROM property.portal_account a WHERE a.customer_id = c.id);

-- @demo-end
