-- =============================================================================
-- 0054_rates_hardship.sql  —  Hardship applications & interest remission.
--
-- A ratepayer in financial hardship can apply for relief (LG Act s564–567): a
-- payment arrangement, a waiver/remission of accrued interest, an extension of
-- time, or a write-off. Applications are logged, then approved or declined by an
-- authorised officer. Approving an interest waiver posts a remission to the
-- ledger (reducing the balance by the waived interest).
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.hardship_application (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id  uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  applicant      text,
  reason         text,
  relief_type    text NOT NULL DEFAULT 'payment_plan',  -- payment_plan | interest_waiver | write_off | extension
  status         text NOT NULL DEFAULT 'applied',       -- applied | approved | declined | withdrawn
  amount         numeric,                                -- relief amount (for waiver/write-off)
  applied_date   date NOT NULL DEFAULT current_date,
  decision_date  date,
  decided_by     text,
  notes          text,
  transaction_id uuid REFERENCES property.assessment_transaction(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  CONSTRAINT hardship_relief_chk CHECK (relief_type IN ('payment_plan','interest_waiver','write_off','extension')),
  CONSTRAINT hardship_status_chk CHECK (status IN ('applied','approved','declined','withdrawn'))
);
CREATE INDEX IF NOT EXISTS idx_hardship_asmt ON property.hardship_application (assessment_id);
CREATE INDEX IF NOT EXISTS idx_hardship_status ON property.hardship_application (status);

CREATE TRIGGER trg_hardship_ts BEFORE INSERT OR UPDATE ON property.hardship_application FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_hardship ON property.hardship_application;
CREATE TRIGGER trg_audit_hardship AFTER INSERT OR UPDATE OR DELETE
  ON property.hardship_application FOR EACH ROW EXECUTE FUNCTION audit.log_change();
