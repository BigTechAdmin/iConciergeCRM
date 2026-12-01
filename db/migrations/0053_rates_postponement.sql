-- =============================================================================
-- 0053_rates_postponement.sql  —  Postponed / deferred rates (LG Act s585–595).
--
-- Where land is valued higher than its current use warrants (e.g. rural land
-- with subdivision/redevelopment potential), the ratepayer pays rates on the
-- lower "attributable" value and the difference is POSTPONED. Postponed rates
-- accrue, and the portion that has been postponed for 5 years is written off
-- each year (s591). If the land use changes, postponed rates become payable.
--
--   * rate_assessment.postponement_value — the attributable (reduced) value that
--     rates are actually charged on; NULL means the land is not postponed.
--   * assessment_postponement — the postponed amount raised each year, with
--     accrued interest and a status (active / written_off / recovered).
-- =============================================================================

ALTER TABLE property.rate_assessment
  ADD COLUMN IF NOT EXISTS postponement_value numeric;   -- attributable value (NULL = not postponed)

CREATE TABLE IF NOT EXISTS property.assessment_postponement (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id     uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  financial_year_id uuid REFERENCES property.financial_year(id) ON DELETE SET NULL,
  year_code         text,
  postponed_amount  numeric NOT NULL DEFAULT 0,       -- rates postponed this year (principal)
  interest_accrued  numeric NOT NULL DEFAULT 0,       -- interest accrued on the postponed amount
  status            text NOT NULL DEFAULT 'active',   -- active | written_off | recovered
  raised_date       date NOT NULL DEFAULT current_date,
  resolved_date     date,
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  CONSTRAINT postponement_status_chk CHECK (status IN ('active','written_off','recovered'))
);
CREATE INDEX IF NOT EXISTS idx_postponement_asmt ON property.assessment_postponement (assessment_id);
CREATE INDEX IF NOT EXISTS idx_postponement_status ON property.assessment_postponement (status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_postponement_asmt_year ON property.assessment_postponement (assessment_id, financial_year_id);

CREATE TRIGGER trg_postponement_ts BEFORE INSERT OR UPDATE ON property.assessment_postponement FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_postponement ON property.assessment_postponement;
CREATE TRIGGER trg_audit_postponement AFTER INSERT OR UPDATE OR DELETE
  ON property.assessment_postponement FOR EACH ROW EXECUTE FUNCTION audit.log_change();
