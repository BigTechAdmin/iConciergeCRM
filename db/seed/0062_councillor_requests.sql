-- =============================================================================
-- 0062 — Councillor Requests (reference / demo catalogue)
-- -----------------------------------------------------------------------------
-- Seeds the Councillor Requests work area: a "Councillor Request" category and
-- a worked example type, "Claim for Reimbursement", flagged kind='councillor'
-- so it appears only in the Councillor Requests screens (never in the ordinary
-- Service Requests catalogue or the resident portal). The claim's structured
-- intake fields mirror the council's Payment of Expenses & Provision of
-- Facilities policy (phone/internet, travel, care) so a lodged claim captures
-- everything an authorising officer needs.
-- =============================================================================

-- --- Category ---------------------------------------------------------------
INSERT INTO property.sr_category (code, name, sort_order) VALUES
  ('COUNCILLOR', 'Councillor Request', 500)
ON CONFLICT (code) DO NOTHING;

-- --- Type: Claim for Reimbursement ------------------------------------------
INSERT INTO property.sr_request_type
  (code, category_id, name, public_description, synonyms, kind,
   sla_minutes, response_minutes, action_group_id, org_unit_id,
   is_possible_hazard, is_possible_claim, location_mode, sort_order)
SELECT 'CR_REIMBURSE', c.id,
       'Claim for Reimbursement',
       'Councillor claim for reimbursement of expenses under Council''s Payment of Expenses and Provision of Facilities to the Mayor, Deputy Mayor & Councillors Policy.',
       'Claim, Reimbursement, Expenses, Councillor, Allowance',
       'councillor',
       10*24*60, 5*24*60, ag.id, ag.org_unit_id,
       false, false, 'none', 10
  FROM property.sr_category c
  JOIN property.sr_action_group ag ON ag.code = 'CUSTOMER'
 WHERE c.code = 'COUNCILLOR'
ON CONFLICT (code) DO NOTHING;

-- Point it at the standard workflow + a responsible email (as the SR seed does).
UPDATE property.sr_request_type t
   SET workflow_id = COALESCE(t.workflow_id, (SELECT id FROM property.sr_workflow WHERE code='standard')),
       responsible_email = COALESCE(t.responsible_email, 'governance@council.example')
 WHERE t.code = 'CR_REIMBURSE';

-- --- Structured intake fields for the claim ---------------------------------
INSERT INTO property.sr_type_field (type_id, seq, field_key, label, field_type, is_required, help_text, show_public)
SELECT t.id, v.seq, v.field_key, v.label, v.field_type, v.is_required, v.help_text, false
  FROM property.sr_request_type t
  JOIN (VALUES
    (1, 'mobile_phone_calls', 'Mobile Phone Calls ($)',                                    'number',   false, 'Reimbursable mobile phone call costs for the billing period.'),
    (2, 'home_internet',      'Home Internet ($)',                                         'number',   false, 'Reimbursable home internet costs for the billing period.'),
    (3, 'billing_period_from','Billing Period From',                                       'date',     false, 'Start of the billing period this claim covers.'),
    (4, 'travel_expenses',    'Travel Expenses ($)',                                       'number',   false, 'Public transport fares or use of vehicle — up to a maximum of $750 per Councillor per year.'),
    (5, 'travel_details',     'Travel Expenses Details',                                   'textarea', false, 'Describe the travel being claimed.'),
    (6, 'care_expenses',      'Care Expenses ($)',                                         'number',   false, 'Carer / dependant care costs incurred to attend to Council business.'),
    (7, 'care_details',       'Care Expenses Details',                                     'textarea', false, 'Describe the care expenses being claimed.'),
    (8, 'certified',          'I certify that this claim is in accordance with Council''s policy and the expenses were incurred as a direct result of Council business', 'checkbox', true, 'Certification is required before the claim can be lodged.')
  ) AS v(seq, field_key, label, field_type, is_required, help_text)
    ON TRUE
 WHERE t.code = 'CR_REIMBURSE'
ON CONFLICT (type_id, field_key) DO NOTHING;
