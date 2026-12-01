-- =============================================================================
-- 0164 — Configurable fields for HR forms.
-- HR form types now carry a JSON field definition, so an authorised user can add
-- or remove fields on any form without a code change. Each field is
--   { "key","label","type","required","options"? }  where type is one of
--   text | textarea | date | number | select. Idempotent.
-- =============================================================================

ALTER TABLE property.hr_form_type ADD COLUMN IF NOT EXISTS fields jsonb NOT NULL DEFAULT '[]'::jsonb;

-- sensible starting fields for the seeded catalogue (only when still empty)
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

-- fallback for any remaining form type: a single details field
UPDATE property.hr_form_type SET fields = '[
  {"key":"reason","label":"Details","type":"textarea","required":true}
]'::jsonb
WHERE fields = '[]'::jsonb;
