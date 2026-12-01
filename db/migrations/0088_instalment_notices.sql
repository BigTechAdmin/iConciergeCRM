-- =============================================================================
-- 0088_instalment_notices.sql
--
-- Per-instalment rate notices. An annual notice lists all instalments; a
-- per-instalment notice is a coupon for one instalment. `instalment_seq` records
-- which instalment a notice is for (NULL for annual / whole-of-account notices).
-- Idempotent.
-- =============================================================================

ALTER TABLE property.rate_notice
  ADD COLUMN IF NOT EXISTS instalment_seq int;

CREATE INDEX IF NOT EXISTS idx_rate_notice_instalment
  ON property.rate_notice (assessment_id, financial_year_id, instalment_seq);
