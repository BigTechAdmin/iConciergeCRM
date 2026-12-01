-- =============================================================================
-- 0039_planning.sql  —  Building & Planning catalogue + demo applications.
--
-- Seeds the assessment lifecycle statuses, the application-type catalogue, the
-- referral bodies, a standard condition-of-consent library, and a couple of
-- live demo applications at different points on the statutory clock. Idempotent.
-- =============================================================================

-- --- Lifecycle statuses ------------------------------------------------------
INSERT INTO property.da_status (code, name, stage, is_open, is_final, stops_clock, color, sort_order) VALUES
  ('lodged',                'Lodged',                 'lodgement',     true,  false, false, '#3b82f6', 10),
  ('accepted',              'Accepted',               'assessment',    true,  false, false, '#0ea5e9', 20),
  ('on_notification',       'On public notification', 'notification',  true,  false, false, '#f59e0b', 30),
  ('under_assessment',      'Under assessment',       'assessment',    true,  false, false, '#8b5cf6', 40),
  ('awaiting_info',         'Awaiting information',    'assessment',    true,  false, true,  '#9ca3af', 50),
  ('referral',              'Out for referral',       'assessment',    true,  false, false, '#6366f1', 60),
  ('determination_pending', 'Ready for determination','determination', true,  false, false, '#7c3aed', 70),
  ('approved',              'Approved',               'determined',    false, true,  false, '#16a34a', 80),
  ('deferred',              'Deferred commencement',  'determined',    false, true,  false, '#65a30d', 85),
  ('refused',               'Refused',                'determined',    false, true,  false, '#dc2626', 90),
  ('withdrawn',             'Withdrawn',              'closed',        false, true,  false, '#6b7280', 95),
  ('lapsed',                'Lapsed',                 'closed',        false, true,  false, '#6b7280', 100)
ON CONFLICT (code) DO NOTHING;

-- --- Application-type catalogue ----------------------------------------------
INSERT INTO property.da_application_type (code, prefix, name, category, statutory_days, notification_required, notification_days, requires_owner_consent, default_fee, description, sort_order) VALUES
  ('DA',   'DA',   'Development Application',            'development',  40, true,  14, true, 0, 'Standard development application under the EP&A Act.', 10),
  ('CDC',  'CDC',  'Complying Development Certificate',  'complying',    20, false, 0,  true, 0, 'Complying development assessed against the SEPP.', 20),
  ('CC',   'CC',   'Construction Certificate',          'construction', 40, false, 0,  true, 0, 'Construction certificate following a consent.', 30),
  ('OC',   'OC',   'Occupation Certificate',            'occupation',   40, false, 0,  false,0, 'Occupation certificate to occupy/use a building.', 40),
  ('SC',   'SC',   'Subdivision Certificate',           'subdivision',  40, false, 0,  true, 0, 'Certifies a plan of subdivision may be registered.', 50),
  ('S68',  'S68',  'Section 68 Approval',               'approval',     40, false, 0,  true, 0, 'Local Government Act s68 activity approval.', 60),
  ('MOD',  's4.55','Modification of Consent (s4.55)',   'modification', 40, true,  14, true, 0, 'Application to modify an existing consent.', 70)
ON CONFLICT (code) DO NOTHING;

-- --- Referral bodies ---------------------------------------------------------
INSERT INTO property.da_referral_body (code, name, kind, is_concurrence, default_days, sort_order) VALUES
  ('HEALTH',   'Environmental Health',        'internal', false, 14, 10),
  ('ENG',      'Development Engineering',     'internal', false, 21, 20),
  ('ENV',      'Environment & Sustainability','internal', false, 21, 30),
  ('HERITAGE', 'Heritage Advisor',            'internal', false, 21, 40),
  ('TRAFFIC',  'Traffic & Transport',         'internal', false, 21, 50),
  ('RFS',      'NSW Rural Fire Service',       'external', true,  28, 60),
  ('WATER',    'Water Authority',              'external', true,  28, 70),
  ('RMS',      'Transport for NSW',            'external', true,  28, 80)
ON CONFLICT (code) DO NOTHING;

-- --- Condition-of-consent library --------------------------------------------
INSERT INTO property.da_condition_library (code, category, title, text, sort_order) VALUES
  ('GEN-1',   'general',      'Approved plans',          'The development must be carried out in accordance with the approved plans and documents, except as amended by the conditions of this consent.', 10),
  ('GEN-2',   'general',      'Compliance with the BCA', 'All building work must be carried out in accordance with the provisions of the Building Code of Australia.', 20),
  ('CC-1',    'prior_to_cc',  'Long service levy',       'Prior to the issue of a Construction Certificate, the long service levy must be paid to the Long Service Corporation.', 30),
  ('CC-2',    'prior_to_cc',  'Section 7.11 contribution','Prior to the issue of a Construction Certificate, the applicable development contribution must be paid to Council.', 40),
  ('WORKS-1', 'during_works', 'Hours of work',           'Building work may only be carried out between 7.00am and 5.00pm Monday to Friday and 8.00am to 1.00pm Saturday, with no work on Sundays or public holidays.', 50),
  ('WORKS-2', 'during_works', 'Sediment control',        'Erosion and sediment control measures must be installed prior to works and maintained for the duration of construction.', 60),
  ('OC-1',    'prior_to_oc',  'Occupation Certificate',  'The building must not be occupied or used until an Occupation Certificate has been issued.', 70),
  ('ONG-1',   'ongoing',      'Landscaping maintenance', 'All landscaping shown on the approved plans must be maintained for the life of the development.', 80)
ON CONFLICT (code) DO NOTHING;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- --- Demo applications -------------------------------------------------------
DO $$
DECLARE p1 uuid; p2 uuid; cust uuid; tDA uuid; tSC uuid; sLodged uuid; sAssess uuid; sNotif uuid; app1 uuid; app2 uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM property.da_application) THEN RETURN; END IF;
  SELECT id INTO p1 FROM property.property WHERE formatted_address ILIKE '%Rosewood%' ORDER BY formatted_address LIMIT 1;
  IF p1 IS NULL THEN SELECT id INTO p1 FROM property.property ORDER BY property_number LIMIT 1; END IF;
  SELECT id INTO p2 FROM property.property WHERE formatted_address ILIKE '%Kentucky%' ORDER BY formatted_address LIMIT 1;
  IF p2 IS NULL THEN SELECT id INTO p2 FROM property.property ORDER BY property_number OFFSET 1 LIMIT 1; END IF;
  SELECT id INTO cust FROM property.customer WHERE full_name ILIKE '%Gloria%' LIMIT 1;
  SELECT id INTO tDA FROM property.da_application_type WHERE code='DA';
  SELECT id INTO tSC FROM property.da_application_type WHERE code='SC';
  SELECT id INTO sLodged FROM property.da_status WHERE code='lodged';
  SELECT id INTO sAssess FROM property.da_status WHERE code='under_assessment';
  SELECT id INTO sNotif  FROM property.da_status WHERE code='on_notification';

  INSERT INTO property.da_application (application_number, type_id, category, source, property_id, applicant_customer_id, owner_customer_id, applicant_name, owner_consent,
     description, estimated_cost, number_of_dwellings, number_of_storeys, status_id, lodged_date, accepted_date, statutory_days, fee_total, notes)
  VALUES ('DA-2026/0001', tDA, 'development', 'counter', p1, cust, cust, 'Gloria Jean', true,
     'Demolition of existing dwelling and construction of a two-storey dwelling with in-ground swimming pool.', 685000, 1, 2, sAssess,
     current_date - 22, current_date - 20, 40, 4120, 'Neighbour notification completed with no objections.')
  RETURNING id INTO app1;

  INSERT INTO property.da_application (application_number, type_id, category, source, property_id, applicant_customer_id, applicant_name, owner_consent,
     description, estimated_cost, number_of_lots, status_id, lodged_date, statutory_days, fee_total, notes)
  VALUES ('SC-2026/0002', tSC, 'subdivision', 'portal', p2, cust, 'Gloria Jean', true,
     'Torrens title subdivision of one lot into five residential allotments.', 120000, 5, sNotif,
     current_date - 8, 40, 2860, NULL)
  RETURNING id INTO app2;
  UPDATE property.da_application SET portal_reference='PAN-284417' WHERE id=app2;

  INSERT INTO property.da_status_history (application_id, from_status_id, to_status_id, note, clock_day)
    VALUES (app1, NULL, sLodged, 'Application lodged', 0), (app1, sLodged, sAssess, 'Accepted and under assessment', 2),
           (app2, NULL, sLodged, 'Lodged via NSW Planning Portal', 0), (app2, sLodged, sNotif, 'Placed on public notification', 1);

  INSERT INTO property.da_referral (application_id, referral_body_id, body_name, kind, referred_date, due_date, response)
    SELECT app1, id, name, kind, current_date - 18, current_date - 4, 'no_objection' FROM property.da_referral_body WHERE code='HEALTH';
  INSERT INTO property.da_referral (application_id, referral_body_id, body_name, kind, is_concurrence, referred_date, due_date, response)
    SELECT app1, id, name, kind, is_concurrence, current_date - 18, current_date + 4, 'pending' FROM property.da_referral_body WHERE code='ENG';

  INSERT INTO property.da_submission (application_id, submitter_name, kind, received_date, summary)
    VALUES (app2, 'M. Nguyen (adjoining owner)', 'objection', current_date - 3, 'Concerns about overshadowing and additional traffic from the new lots.');

  -- advance the number sequence past the demo range
  UPDATE meta.sequence_generator SET next_value = GREATEST(next_value, 3) WHERE code='DA_APPLICATION_NUMBER';
END $$;

-- @demo-end
