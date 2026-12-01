-- =============================================================================
-- 0068 — Default field definitions for the seeded HR forms.
-- (Migration 0164 adds the column and back-fills any pre-existing forms, but the
-- demo catalogue is inserted by seed 0064 which runs after the migration — so the
-- starting fields are applied here. Only touches forms still on the empty default.)
-- Idempotent.
-- =============================================================================

UPDATE property.hr_form_type SET fields = '[
  {"key":"leave_type","label":"Leave type","type":"select","required":true,"options":["Annual","Sick / personal","Carer''s","Long service","Unpaid","Compassionate"]},
  {"key":"from","label":"First day","type":"date","required":true},
  {"key":"to","label":"Last day","type":"date","required":true},
  {"key":"reason","label":"Reason (optional)","type":"textarea","required":false}
]'::jsonb
WHERE code = 'leave' AND fields = '[]'::jsonb;

UPDATE property.hr_form_type SET fields = '[
  {"key":"work_date","label":"Date worked","type":"date","required":true},
  {"key":"correct_hours","label":"Correct hours","type":"number","required":true},
  {"key":"reason","label":"What needs correcting","type":"textarea","required":true}
]'::jsonb
WHERE code = 'timesheet_correction' AND fields = '[]'::jsonb;

UPDATE property.hr_form_type SET fields = '[
  {"key":"detail","label":"What has changed","type":"textarea","required":true}
]'::jsonb
WHERE code = 'change_details' AND fields = '[]'::jsonb;

UPDATE property.hr_form_type SET fields = '[
  {"key":"amount","label":"Amount ($)","type":"number","required":true},
  {"key":"detail","label":"What it was for","type":"textarea","required":true}
]'::jsonb
WHERE code = 'reimbursement' AND fields = '[]'::jsonb;

UPDATE property.hr_form_type SET fields = '[
  {"key":"reason","label":"Details","type":"textarea","required":true}
]'::jsonb
WHERE fields = '[]'::jsonb;
