-- =============================================================================
-- 0051_rates_recovery.sql  —  Debt recovery / overdue notices.
--
-- The recovery workflow escalates an overdue assessment through stages
-- (reminder → overdue notice → final notice → legal referral), each logged as a
-- recovery_action with the balance at the time and an optional generated notice.
-- =============================================================================

-- Allow overdue as a notice type (reminder/final already allowed by 0038).
ALTER TABLE property.rate_notice DROP CONSTRAINT IF EXISTS rate_notice_type_chk;
ALTER TABLE property.rate_notice ADD CONSTRAINT rate_notice_type_chk
  CHECK (notice_type IN ('annual','instalment','reminder','overdue','final','supplementary'));

CREATE TABLE IF NOT EXISTS property.recovery_action (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id  uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  stage          text NOT NULL DEFAULT 'reminder',   -- reminder | overdue_notice | final_notice | legal_referral | payment_plan | resolved
  action_date    date NOT NULL DEFAULT current_date,
  amount         numeric,                            -- balance at the time of the action
  notes          text,
  notice_id      uuid REFERENCES property.rate_notice(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  CONSTRAINT recovery_stage_chk CHECK (stage IN ('reminder','overdue_notice','final_notice','legal_referral','payment_plan','resolved'))
);
CREATE INDEX IF NOT EXISTS idx_recovery_asmt ON property.recovery_action (assessment_id);
CREATE INDEX IF NOT EXISTS idx_recovery_date ON property.recovery_action (action_date);

CREATE TRIGGER trg_recovery_ts BEFORE INSERT OR UPDATE ON property.recovery_action FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

DROP TRIGGER IF EXISTS trg_audit_recovery ON property.recovery_action;
CREATE TRIGGER trg_audit_recovery AFTER INSERT OR UPDATE OR DELETE
  ON property.recovery_action FOR EACH ROW EXECUTE FUNCTION audit.log_change();
