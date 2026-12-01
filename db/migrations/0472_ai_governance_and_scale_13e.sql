-- =============================================================================
-- 0472: AI governance and scale (the Market Leadership Requirements, ML-40 and
-- ML-44; build 13e).
--
-- 1. Where the council's AI provider keeps its data, as the council declares
--    it, and a switch that refuses every AI call unless that is Australia.
-- 2. The review of each AI use in the register: who reviewed it, when, the
--    risk they rated it and how its output is checked by a person.
-- 3. A trigram index on the assessment number, so finding an assessment by
--    part of its number stays quick at 150,000 assessments (the load test
--    found it was the slowest search at that size).
-- Additive: nothing that exists changes.
-- =============================================================================
ALTER TABLE property.sr_ai_config
  ADD COLUMN IF NOT EXISTS data_region text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS require_australia boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS region_note text;
DO $$ BEGIN
  ALTER TABLE property.sr_ai_config ADD CONSTRAINT sr_ai_config_region_chk CHECK (data_region IN ('au','overseas','unknown'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS property.ai_use_review (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feature       text NOT NULL UNIQUE,
  reviewed_by   uuid,
  reviewed_name text NOT NULL,
  reviewed_role text,
  reviewed_on   date NOT NULL,
  risk          text NOT NULL,
  note          text,
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_use_review_risk_chk CHECK (risk IN ('low','medium','high'))
);
DROP TRIGGER IF EXISTS trg_audit_ai_use_review ON property.ai_use_review;
CREATE TRIGGER trg_audit_ai_use_review AFTER INSERT OR UPDATE OR DELETE ON property.ai_use_review FOR EACH ROW EXECUTE FUNCTION audit.log_change();

CREATE INDEX IF NOT EXISTS idx_rate_assessment_number_trgm ON property.rate_assessment USING gin (assessment_number gin_trgm_ops);
