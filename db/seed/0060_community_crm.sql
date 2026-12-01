-- =============================================================================
-- 0060_community_crm.sql — Community & Stakeholder Engagement CRM demo data.
--
-- Segments mirror the tag columns of the council's existing "Community Database"
-- spreadsheet, grouped for a tidy UI. A small, entirely fictitious sample of
-- organisations + contacts (de-identified, mapped from the shared sample) shows
-- the segmentation, grant history, a mail-out campaign and reminders working.
-- Idempotent.
-- =============================================================================

-- --- Segments (the spreadsheet's Y/N tag columns) ----------------------------
INSERT INTO property.community_segment (code, name, grouping, sort_order) VALUES
  -- Advisory committees & panels
  ('ANIMAL_ADVISORY',   'Animal Advisory Committee',                    'Committees & panels', 10),
  ('CULTURAL_DAY',      'Cultural Day Steering Committee',              'Committees & panels', 20),
  ('INCLUSION',         'Inclusion (Disability, Aged & Carers) Advisory Committee', 'Committees & panels', 30),
  ('PUBLIC_ART',        'Public Art Panel',                            'Committees & panels', 40),
  ('ARTS_CULTURE',      'Arts and Culture Committee',                  'Committees & panels', 50),
  ('COMMUNITY_SAFETY',  'Community Safety Committee',                   'Committees & panels', 60),
  ('SCULPTURE_PRIZE',   'Small Sculpture Prize Committee',             'Committees & panels', 70),
  ('CITIZENSHIP_CTTE',  'Citizenship Awards Committee',                'Committees & panels', 80),
  ('PLAQUES_ADVISORY',  'Plaques Advisory Committee',                  'Committees & panels', 90),
  ('YOUTH_FORUM',       'Youth Services Forum',                        'Committees & panels', 100),
  -- Community sectors
  ('CHARITIES',         'Charities',                                   'Community sectors', 110),
  ('CHILDCARE',         'Childcare',                                   'Community sectors', 120),
  ('COMMUNITY_ORGS',    'Community Organisations',                     'Community sectors', 130),
  ('ENVIRONMENTAL',     'Environmental',                               'Community sectors', 140),
  ('EMERGENCY_SERVICES','Emergency Services',                          'Community sectors', 150),
  ('RESIDENT_GROUPS',   'Resident Groups',                             'Community sectors', 160),
  ('REGISTERED_CLUBS',  'Registered Clubs',                            'Community sectors', 170),
  ('SERVICE_CLUBS',     'Service Clubs',                               'Community sectors', 180),
  ('SPORTS_REC',        'Sports and Recreation',                       'Community sectors', 190),
  -- Cultural & wellbeing networks
  ('CULTURAL_GROUPS',   'Cultural Community Groups',                   'Cultural & networks', 200),
  ('DEMENTIA_ALLIANCE', 'Dementia Alliance',                           'Cultural & networks', 210),
  ('SUICIDE_PREVENTION','Eastern Sydney Suicide Prevention Network',   'Cultural & networks', 220),
  ('MENS_CHAT',         'Men''s Chat Group',                           'Cultural & networks', 230),
  -- Civic & government
  ('CHAMBERS',          'Chambers of Commerce',                        'Civic & government', 240),
  ('CONSULATES',        'Consulates',                                  'Civic & government', 250),
  ('COUNCILLORS',       'Councillors',                                 'Civic & government', 260),
  ('EX_COUNCILLORS',    'Ex-Councillors',                              'Civic & government', 270),
  ('POLITICIANS',       'Politicians / Other councils'' staff',        'Civic & government', 280),
  ('PREV_LEADERS',      'Previous Community Leaders',                  'Civic & government', 290),
  -- Recognition & grants
  ('CITIZEN_AWARDS',    'Citizen Award Winners',                       'Recognition & grants', 300),
  ('GRANT_RECIPIENTS',  'Previous Grant Recipients',                   'Recognition & grants', 310),
  -- Religion
  ('RELIGIOUS',         'Religious Establishments / Organisations',    'Religion', 320),
  -- Schools & libraries
  ('SCHOOL_OSHC',       'Schools — After School Care',                 'Schools & libraries', 330),
  ('SCHOOL_HIGH',       'Schools — High',                              'Schools & libraries', 340),
  ('SCHOOL_PRIMARY',    'Schools — Prep & Primary',                    'Schools & libraries', 350),
  ('JUNIOR_LIBRARY',    'Junior Library contact list',                 'Schools & libraries', 360)
ON CONFLICT (code) DO NOTHING;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- --- Sample organisations (fictitious) ---------------------------------------
INSERT INTO property.community_organisation (name, org_type, industry, suburb, state, postcode, in_lga, source, email, phone)
SELECT v.name, v.org_type, v.industry, v.suburb, 'NSW', v.postcode, v.in_lga, 'Community Database import', v.email, v.phone
FROM (VALUES
  ('A Unique Hug',                 'charity',        'Charity — bereavement support',    'PADDINGTON',   '2021', true,  'hello@auniquehug.example',       '02 9000 1001'),
  ('Ability Links NSW',            'community',      'Disability support',               'WOOLLOOMOOLOO','2011', false, 'contact@abilitylinks.example',   '02 9000 1002'),
  ('All Saints Church',            'religious',      'Place of worship',                 'ARMIDALE',     '2350', true,  'office@allsaints.example',       '02 9000 1003'),
  ('Allegra Spender''s Office',    'government',     'Federal member — electorate office','EDGECLIFF',   '2027', true,  'office@wentworth.example',       '02 9000 1004'),
  ('Consulate-General of France',  'consulate',      'Consular mission',                 'SYDNEY',       '2000', false, 'info@consulfrance.example',      '02 9000 1005'),
  ('Double Bay Public School',     'school',         'Primary education',                'DOUBLE BAY',   '2028', true,  'admin@dbps.example',             '02 9000 1006'),
  ('Rose Bay Secondary College',   'school',         'Secondary education',              'ROSE BAY',     '2029', true,  'admin@rbsc.example',             '02 9000 1007'),
  ('Paddington Residents Association','resident_group','Resident advocacy',              'PADDINGTON',   '2021', true,  'convenor@paddingtonresidents.example','02 9000 1008'),
  ('Rotary Club of Armidale',      'club',           'Service club',                     'ARMIDALE',     '2350', true,  'secretary@rotaryarmidale.example','02 9000 1009'),
  ('Eastside Community Arts Inc',  'community',      'Community arts',                   'BONDI JUNCTION','2022',true,  'hello@eastsidearts.example',     '02 9000 1010')
) AS v(name, org_type, industry, suburb, postcode, in_lga, email, phone)
WHERE NOT EXISTS (SELECT 1 FROM property.community_organisation o WHERE o.name = v.name);

-- --- Sample contacts (one representative each; fictitious) --------------------
-- CONSENT IS STATED HERE, not left to the column default. It used to be
-- omitted, so the demo register asserted that ten fictitious people had agreed
-- to mail-outs because a DEFAULT said so, and that is the same omission that
-- made the importer assert consent for real people. Two of the ten now decline
-- (Thomas Whitfield takes email but not SMS, Geoffrey Sullivan takes neither),
-- so the audience preview's "no email consent" and "no SMS consent" skip
-- reasons are visible in the demo rather than being paths a council first meets
-- on its own contact register. See migration 0282.
INSERT INTO property.community_contact
  (organisation_id, title, first_name, surname, position, email, phone, mobile, suburb, state, postcode, in_lga, source, last_verified_at, date_entered,
   consent_email, consent_sms)
SELECT o.id, v.title, v.first_name, v.surname, v.position, v.email, v.phone, v.mobile, o.suburb, 'NSW', o.postcode, o.in_lga,
       'Community Database import', v.verified, v.entered::date,
       v.c_email, v.c_sms
FROM (VALUES
  ('A Unique Hug',                  'Ms',  'Harriet', 'Nolan',    'Coordinator',            'harriet.nolan@auniquehug.example',    '02 9000 1001', '0400 000 101', (now() - interval '2 months'),  '2024-03-03', true,  true),
  ('Ability Links NSW',             'Mr',  'Sanjay',  'Rao',      'Linker',                 'sanjay.rao@abilitylinks.example',     '02 9000 1002', '0400 000 102', (now() - interval '20 months'), '2023-01-04', true,  true),
  ('All Saints Church',             'Rev', 'Thomas',  'Whitfield','Minister',               'thomas.whitfield@allsaints.example',  '02 9000 1003', '0400 000 103', (now() - interval '15 months'), '2023-06-05', true,  false),
  ('Allegra Spender''s Office',     'Ms',  'Priya',   'Menon',    'Community Engagement Officer','priya.menon@wentworth.example',   '02 9000 1004', '0400 000 104', (now() - interval '1 month'),   '2025-02-06', true,  true),
  ('Consulate-General of France',   'Mr',  'Julien',  'Laurent',  'Cultural Attaché',       'julien.laurent@consulfrance.example',  '02 9000 1005', '0400 000 105', (now() - interval '5 months'),  '2024-09-07', true,  true),
  ('Double Bay Public School',      'Ms',  'Eleanor', 'Fitzgerald','Principal',             'eleanor.fitzgerald@dbps.example',     '02 9000 1006', '0400 000 106', (now() - interval '3 months'),  '2024-11-08', true,  true),
  ('Rose Bay Secondary College',    'Mr',  'David',   'Okafor',   'Deputy Principal',       'david.okafor@rbsc.example',           '02 9000 1007', '0400 000 107', (now() - interval '18 months'), '2023-04-09', true,  true),
  ('Paddington Residents Association','Dr','Margaret','Ashby',    'Convenor',               'margaret.ashby@paddingtonresidents.example','02 9000 1008','0400 000 108',(now() - interval '9 months'), '2024-01-10', true,  true),
  ('Rotary Club of Armidale',       'Mr',  'Geoffrey','Sullivan', 'Secretary',              'geoffrey.sullivan@rotaryarmidale.example','02 9000 1009','0400 000 109',(now() - interval '6 months'), '2024-07-11', false, false),
  ('Eastside Community Arts Inc',   'Ms',  'Amara',   'Diallo',   'Artistic Director',      'amara.diallo@eastsidearts.example',   '02 9000 1010', '0400 000 110', (now() - interval '26 months'), '2022-10-12', true,  true)
) AS v(org_name, title, first_name, surname, position, email, phone, mobile, verified, entered, c_email, c_sms)
JOIN property.community_organisation o ON o.name = v.org_name
WHERE NOT EXISTS (
  SELECT 1 FROM property.community_contact c
   WHERE c.organisation_id = o.id AND c.first_name = v.first_name AND c.surname = v.surname);

-- --- Tag contacts into segments ----------------------------------------------
INSERT INTO property.community_contact_segment (contact_id, segment_id)
SELECT c.id, s.id
FROM (VALUES
  ('A Unique Hug',                   'CHARITIES'),
  ('A Unique Hug',                   'COMMUNITY_ORGS'),
  ('Ability Links NSW',              'COMMUNITY_ORGS'),
  ('Ability Links NSW',              'INCLUSION'),
  ('All Saints Church',              'RELIGIOUS'),
  ('Allegra Spender''s Office',      'POLITICIANS'),
  ('Consulate-General of France',    'CONSULATES'),
  ('Consulate-General of France',    'CULTURAL_GROUPS'),
  ('Double Bay Public School',       'SCHOOL_PRIMARY'),
  ('Double Bay Public School',       'JUNIOR_LIBRARY'),
  ('Rose Bay Secondary College',     'SCHOOL_HIGH'),
  ('Paddington Residents Association','RESIDENT_GROUPS'),
  ('Rotary Club of Armidale',        'SERVICE_CLUBS'),
  ('Rotary Club of Armidale',        'REGISTERED_CLUBS'),
  ('Eastside Community Arts Inc',    'GRANT_RECIPIENTS'),
  ('Eastside Community Arts Inc',    'ARTS_CULTURE'),
  ('Eastside Community Arts Inc',    'CULTURAL_GROUPS')
) AS v(org_name, seg_code)
JOIN property.community_organisation o ON o.name = v.org_name
JOIN property.community_contact c ON c.organisation_id = o.id
JOIN property.community_segment s ON s.code = v.seg_code
ON CONFLICT (contact_id, segment_id) DO NOTHING;

-- --- Grant history for the previous grant recipient --------------------------
INSERT INTO property.community_grant_history (organisation_id, contact_id, grant_name, program, financial_year, amount, status, decision_date, notes)
SELECT o.id, c.id, v.grant_name, v.program, v.fy, v.amount, v.status, v.decided::date, v.notes
FROM (VALUES
  ('Eastside Community Arts Inc', 'Creative Communities Grant', 'Community Grants Program', '2024/25', 8500.00, 'acquitted', '2024-09-15', 'Mural project on Bondi Rd — acquitted in full.'),
  ('Eastside Community Arts Inc', 'Small Sculpture Prize Support','Cultural Grants',        '2025/26', 5000.00, 'awarded',   '2025-08-01', 'Support for the annual small sculpture prize.')
) AS v(org_name, grant_name, program, fy, amount, status, decided, notes)
JOIN property.community_organisation o ON o.name = v.org_name
LEFT JOIN property.community_contact c ON c.organisation_id = o.id
WHERE NOT EXISTS (
  SELECT 1 FROM property.community_grant_history g
   WHERE g.organisation_id = o.id AND g.grant_name = v.grant_name AND COALESCE(g.financial_year,'') = v.fy);

-- --- An example draft mail-out campaign (targets Consulates) ------------------
INSERT INTO property.community_campaign (name, channel, subject, body, audience, status)
SELECT 'Local Government Week — Consulate reception',
       'email',
       'You''re invited: Local Government Week reception',
       E'Dear friend of Council,\n\nWe warmly invite your representative to our Local Government Week reception...\n\nKind regards,\nCommunity Engagement Team',
       jsonb_build_object('segmentCodes', jsonb_build_array('CONSULATES'), 'consentOnly', true),
       'draft'
WHERE NOT EXISTS (SELECT 1 FROM property.community_campaign WHERE name = 'Local Government Week — Consulate reception');

-- --- Example reminders --------------------------------------------------------
INSERT INTO property.community_reminder (title, kind, due_date, lead_days, channel, audience, notes)
SELECT v.title, v.kind, v.due::date, v.lead, v.channel, v.audience::jsonb, v.notes
FROM (VALUES
  ('Community Grants Program — round closes', 'deadline', (current_date + interval '21 days')::date, 14, 'email',
     '{"segmentCodes":["GRANT_RECIPIENTS","COMMUNITY_ORGS"]}', 'Remind past applicants the next grant round is closing.'),
  ('Annual details refresh',                  'update_details', (current_date + interval '30 days')::date, 30, 'email',
     '{}', 'Periodic prompt asking every contact to confirm their details are current.')
) AS v(title, kind, due, lead, channel, audience, notes)
WHERE NOT EXISTS (SELECT 1 FROM property.community_reminder r WHERE r.title = v.title);

-- @demo-end
