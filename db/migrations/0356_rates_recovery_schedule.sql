-- =============================================================================
-- 0356  DEBT RECOVERY ON A SCHEDULE, WITH A FEE AT EACH STAGE
--
-- Requirements list v0.1, Release 2, M06 WP01.02: configurable, automated
-- debt-recovery workflows (fees plus proactive reminders and escalation) for
-- overdue rates, alongside interest on the notice.
--
-- Each stage (reminder, overdue notice, final notice, legal referral) has a
-- rule: how many days overdue a debt must be, how long after the previous stage,
-- the smallest balance it applies to, whether a notice is produced, and the fee
-- charged to the assessment when it is taken. A run advances each overdue
-- assessment by at most one stage. It leaves alone an assessment on an active
-- payment arrangement or with a hardship application in hand, and takes up an
-- arrangement that has defaulted.
--
-- Runs are made by an officer or, once the council turns it on, by the daily
-- maintenance run. Every run is logged with what it did to whom.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.recovery_stage_rule (
  stage               text PRIMARY KEY,
  sort_order          int NOT NULL,
  enabled             boolean NOT NULL DEFAULT true,
  days_overdue        int NOT NULL,
  days_after_previous int NOT NULL DEFAULT 14,
  min_balance         numeric NOT NULL DEFAULT 10,
  fee_amount          numeric NOT NULL DEFAULT 0,
  generate_notice     boolean NOT NULL DEFAULT true,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recovery_rule_stage_chk CHECK (stage IN ('reminder', 'overdue_notice', 'final_notice', 'legal_referral')),
  CONSTRAINT recovery_rule_days_chk CHECK (days_overdue >= 0 AND days_after_previous >= 0),
  CONSTRAINT recovery_rule_money_chk CHECK (min_balance >= 0 AND fee_amount >= 0)
);
-- Starting rules for the council to change. Fees start at nothing: what a
-- council charges at each stage is its own adopted fee.
INSERT INTO property.recovery_stage_rule (stage, sort_order, enabled, days_overdue, days_after_previous, min_balance, fee_amount, generate_notice) VALUES
  ('reminder',       1, true,  14,  0, 10, 0, true),
  ('overdue_notice', 2, true,  35, 21, 10, 0, true),
  ('final_notice',   3, true,  56, 21, 50, 0, true),
  ('legal_referral', 4, false, 90, 28, 250, 0, false)
ON CONFLICT (stage) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.recovery_run (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_at      timestamptz NOT NULL DEFAULT now(),
  run_by      uuid,
  automatic   boolean NOT NULL DEFAULT false,
  as_at       date NOT NULL,
  considered  int NOT NULL DEFAULT 0,
  advanced    int NOT NULL DEFAULT 0,
  fees_total  numeric NOT NULL DEFAULT 0,
  skipped     jsonb NOT NULL DEFAULT '{}'::jsonb,
  failed      jsonb NOT NULL DEFAULT '[]'::jsonb
);

ALTER TABLE property.recovery_action
  ADD COLUMN IF NOT EXISTS run_id     uuid REFERENCES property.recovery_run(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS fee_txn_id uuid REFERENCES property.assessment_transaction(id) ON DELETE SET NULL;

ALTER TABLE property.rates_settings
  ADD COLUMN IF NOT EXISTS recovery_automatic   boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS recovery_last_auto_on date;

DROP TRIGGER IF EXISTS trg_audit_recovery_stage_rule ON property.recovery_stage_rule;
CREATE TRIGGER trg_audit_recovery_stage_rule AFTER INSERT OR UPDATE OR DELETE ON property.recovery_stage_rule FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_recovery_run ON property.recovery_run;
CREATE TRIGGER trg_audit_recovery_run AFTER INSERT OR UPDATE OR DELETE ON property.recovery_run FOR EACH ROW EXECUTE FUNCTION audit.log_change();
