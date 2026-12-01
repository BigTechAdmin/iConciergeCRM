-- =============================================================================
-- 0052_rates_exemptions.sql  —  Rate exemptions / non-rateable land.
--
-- Local Government Act 1993 (NSW) s555 lists land that is exempt from ALL rates
-- (places of public worship, schools, public hospitals, Crown land, public
-- charities, etc.); s556 lists land exempt from ORDINARY rates but which may
-- still be liable for some charges. We model this on the assessment:
--   * rateable          — false when the land is exempt
--   * exemption_scope    — 'all' (s555) or 'ordinary' (s556, ordinary rate only)
--   * exemption_section  — '555' | '556'
--   * exemption_reason   — the category (from the RATE_EXEMPTION_REASON lookup)
--   * exemption_date     — when the exemption took effect
-- The levy skips exempt land accordingly.
-- =============================================================================

ALTER TABLE property.rate_assessment
  ADD COLUMN IF NOT EXISTS rateable          boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS exemption_scope   text,
  ADD COLUMN IF NOT EXISTS exemption_section text,
  ADD COLUMN IF NOT EXISTS exemption_reason  text,
  ADD COLUMN IF NOT EXISTS exemption_date    date;

ALTER TABLE property.rate_assessment DROP CONSTRAINT IF EXISTS rate_assessment_exemption_scope_chk;
ALTER TABLE property.rate_assessment ADD CONSTRAINT rate_assessment_exemption_scope_chk
  CHECK (exemption_scope IS NULL OR exemption_scope IN ('all','ordinary'));

CREATE INDEX IF NOT EXISTS idx_rate_assessment_rateable ON property.rate_assessment (rateable) WHERE rateable = false;

-- Standard exemption categories (council-editable lookup).
INSERT INTO meta.lookup_set (code, name, is_system) VALUES
  ('RATE_EXEMPTION_REASON', 'Rate Exemption Reason', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls
JOIN (VALUES
  ('public_worship',   'Place of public worship (s555)',        1),
  ('clergy_residence', 'Residence of a minister of religion',   2),
  ('school',           'School / educational (s555)',           3),
  ('public_hospital',  'Public hospital (s555)',                4),
  ('public_charity',   'Public charity / benevolent (s555)',    5),
  ('crown_land',       'Crown land (s555)',                     6),
  ('public_reserve',   'Public reserve / commons (s555)',       7),
  ('water_sewer',      'Water supply / sewerage authority',     8),
  ('aboriginal_land',  'Aboriginal Land Council land',          9),
  ('ordinary_exempt',  'Exempt from ordinary rates (s556)',    10),
  ('other',            'Other exempt land',                    11)
) AS v(code, label, ord) ON true
WHERE ls.code = 'RATE_EXEMPTION_REASON'
ON CONFLICT (lookup_set_id, code) DO NOTHING;
