-- =============================================================================
-- 0369  DEBT COLLECTION AND LEGAL ACTION LETTERS FROM THE COUNCIL'S TEMPLATES
--
-- Requirements list v0.1, Release 2, M06 WP01.30: debt collection and legal
-- action letters produced from configurable templates within the recovery
-- workflow.
--
-- Each recovery stage (reminder, overdue notice, final notice, legal referral)
-- has a letter template the council words, with merge fields for the
-- ratepayer, the assessment, the property, the amount owing, the fee and the
-- date to pay by. When a recovery action is taken, by an officer or by the
-- scheduled run, its letter is produced from the template and kept with the
-- action, so the letter on file is the letter that was sent even if the
-- template is changed later. A run's letters print together for mailing.
--
-- The templates are seeded as proposed wording for the council to confirm.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.recovery_letter_template (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stage       text NOT NULL UNIQUE,
  name        text NOT NULL,
  subject     text NOT NULL,
  body        text NOT NULL,
  pay_within_days int NOT NULL DEFAULT 14,
  is_active   boolean NOT NULL DEFAULT true,
  confirmed   boolean NOT NULL DEFAULT false,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recovery_letter_stage_chk CHECK (stage IN ('reminder', 'overdue_notice', 'final_notice', 'legal_referral')),
  CONSTRAINT recovery_letter_days_chk CHECK (pay_within_days BETWEEN 0 AND 90)
);

ALTER TABLE property.recovery_action
  ADD COLUMN IF NOT EXISTS letter_template_id uuid REFERENCES property.recovery_letter_template(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS letter_subject text,
  ADD COLUMN IF NOT EXISTS letter_body text;

INSERT INTO property.recovery_letter_template (stage, name, subject, body, pay_within_days) VALUES
  ('reminder', 'Rates reminder', 'Your rates payment is overdue: assessment {{assessment_number}}',
   E'Dear {{ratepayer_name}}\n\nOur records show that {{amount_owing}} in rates and charges on {{property_address}} (assessment {{assessment_number}}) is overdue.\n\nIf you have already paid, thank you, and please disregard this letter. Otherwise please pay by {{pay_by}}. If you are having difficulty paying, please contact us to talk about a payment arrangement.\n\nYours sincerely\n\nRates Officer\n{{council_name}}', 14),
  ('overdue_notice', 'Overdue rates notice', 'Overdue rates notice: assessment {{assessment_number}}',
   E'Dear {{ratepayer_name}}\n\nDespite our earlier reminder, {{amount_owing}} in rates and charges on {{property_address}} (assessment {{assessment_number}}) remains unpaid. Interest is charged on overdue rates.\n\nPlease pay in full by {{pay_by}}, or contact us before then to arrange to pay by instalments.\n\nYours sincerely\n\nRates Officer\n{{council_name}}', 14),
  ('final_notice', 'Final notice before legal action', 'Final notice: assessment {{assessment_number}}',
   E'Dear {{ratepayer_name}}\n\nThis is a final notice. {{amount_owing}} in rates and charges on {{property_address}} (assessment {{assessment_number}}) remains unpaid{{fee_sentence}}.\n\nIf the amount is not paid, or an arrangement made, by {{pay_by}}, the council may begin legal action to recover it without further notice, and the costs of that action may be added to the amount you owe.\n\nYours sincerely\n\nRates Coordinator\n{{council_name}}', 14),
  ('legal_referral', 'Referral for legal recovery', 'Rates referred for legal recovery: assessment {{assessment_number}}',
   E'Dear {{ratepayer_name}}\n\nThe rates and charges of {{amount_owing}} on {{property_address}} (assessment {{assessment_number}}) have not been paid despite our final notice, and the debt has been referred for legal recovery{{fee_sentence}}.\n\nTo stop further action and costs, please pay the full amount or contact us by {{pay_by}}.\n\nYours sincerely\n\nRates Coordinator\n{{council_name}}', 7)
ON CONFLICT (stage) DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_recovery_letter_template ON property.recovery_letter_template;
CREATE TRIGGER trg_audit_recovery_letter_template AFTER INSERT OR UPDATE OR DELETE ON property.recovery_letter_template FOR EACH ROW EXECUTE FUNCTION audit.log_change();
