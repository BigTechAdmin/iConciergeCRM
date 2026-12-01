-- =============================================================================
-- 0035_sr_intake_fields.sql  —  demo intake fields for common request types.
--
-- Structured questions asked when a request of the given type is lodged. These
-- live on the request TYPE (data capture); the workflow keeps its stage
-- checklists (process). Idempotent — keyed by (type, field_key).
-- =============================================================================

INSERT INTO property.sr_type_field (type_id, seq, field_key, label, field_type, options, is_required, help_text, show_public)
SELECT t.id, v.seq, v.field_key, v.label, v.field_type, v.options, v.req, v.help, v.pub
  FROM (VALUES
    -- Abandoned Vehicles — the worked example
    ('ABANDONED_VEH', 1, 'rego',        'Vehicle registration / number plate', 'text',     NULL,                                          true,  'If visible', true),
    ('ABANDONED_VEH', 2, 'makemodel',   'Make, model & colour',                 'text',     NULL,                                          false, NULL,        true),
    ('ABANDONED_VEH', 3, 'how_long',    'How long has it been there?',          'select',   'Less than a week,1-2 weeks,2-4 weeks,Over a month,Not sure', false, NULL, true),
    ('ABANDONED_VEH', 4, 'wheels',      'Does it still have all its wheels?',   'checkbox', NULL,                                          false, NULL,        true),
    -- Illegal dumping
    ('ILLEGAL_DUMP',  1, 'what',        'What has been dumped?',                'text',     NULL,                                          true,  NULL,        true),
    ('ILLEGAL_DUMP',  2, 'volume',      'Approximate volume',                   'select',   'A bag or two,A trailer load,A truck load,More', false, NULL,     true),
    ('ILLEGAL_DUMP',  3, 'hazard',      'Does it look hazardous (chemicals, asbestos)?', 'checkbox', NULL,                                 false, NULL,        true),
    -- Pothole / road surface
    ('POTHOLE',       1, 'lane',        'Which lane / side of the road?',       'text',     NULL,                                          false, NULL,        true),
    ('POTHOLE',       2, 'size',        'Approximate size',                     'select',   'Small,Medium,Large,Very large / dangerous',   false, NULL,        true),
    -- Barking dog
    ('DOG_BARKING',   1, 'address',     'Address the dog is kept at (if known)','text',     NULL,                                          false, NULL,        true),
    ('DOG_BARKING',   2, 'times',       'When does the barking usually happen?','text',     NULL,                                          false, 'e.g. overnight, when owners are out', true),
    ('DOG_BARKING',   3, 'description', 'Description of the dog',               'text',     NULL,                                          false, NULL,        true)
  ) AS v(type_code, seq, field_key, label, field_type, options, req, help, pub)
  JOIN property.sr_request_type t ON t.code = v.type_code
ON CONFLICT (type_id, field_key) DO NOTHING;
