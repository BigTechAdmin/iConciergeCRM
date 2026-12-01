-- =============================================================================
-- 0347  THE RECONCILIATION SCHEDULE AND SIGN-OFF REGISTER
--
-- Requirements list v0.1, Release 1, M05:
--   WP03.02  a reconciliation frequency per module (daily for rates, payables,
--            receivables and purchasing; monthly for the balance sheet), and the
--            reconciliation position in front of staff as it stands now;
--   WP03.08  native reconciliations for every module, payroll and trust among
--            them, instead of spreadsheets of queries;
--   WP03.09  a trial balance for every module.
--
-- The position is computed live, by the API, from the same figures each module
-- already reconciles against its control account. What this migration holds is
-- how often each is due and the record of each one done: who prepared it, the
-- figures as they stood, any explanation of a difference, and who signed it
-- off. Preparer and signer are different people, which the database enforces.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.recon_schedule (
  module        text PRIMARY KEY,
  label         text NOT NULL,
  frequency     text NOT NULL,
  tolerance     numeric(14,2) NOT NULL DEFAULT 0.00,
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 100,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recon_frequency_chk CHECK (frequency IN ('daily', 'weekly', 'fortnightly', 'monthly', 'quarterly')),
  CONSTRAINT recon_tolerance_chk CHECK (tolerance >= 0)
);
INSERT INTO property.recon_schedule (module, label, frequency, sort_order) VALUES
  ('rates',    'Rates debtors to the rates control account',        'daily',       10),
  ('ar',       'Sundry debtors to the debtors control account',     'daily',       20),
  ('ap',       'Creditors to the creditors control account',        'daily',       30),
  ('payments', 'Receipts to the bank and revenue postings',         'daily',       40),
  ('payroll',  'Pay runs to wages, PAYG and super in the ledger',   'fortnightly', 50),
  ('trust',    'Money held in trust to bonds and deposits held',    'monthly',     60),
  ('assets',   'Asset register to fixed assets in the ledger',      'monthly',     70),
  ('reserves', 'Reserves to the reserve accounts',                  'monthly',     80)
ON CONFLICT (module) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.recon_signoff (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module             text NOT NULL REFERENCES property.recon_schedule(module),
  as_at              date NOT NULL,
  ledger_balance     numeric(16,2) NOT NULL,
  module_balance     numeric(16,2) NOT NULL,
  difference         numeric(16,2) NOT NULL,
  figures            jsonb NOT NULL DEFAULT '{}'::jsonb,
  explanation        text,
  status             text NOT NULL DEFAULT 'prepared',
  prepared_by        uuid NOT NULL,
  prepared_at        timestamptz NOT NULL DEFAULT now(),
  signed_off_by      uuid,
  signed_off_at      timestamptz,
  CONSTRAINT recon_signoff_status_chk CHECK (status IN ('prepared', 'signed_off')),
  CONSTRAINT recon_signoff_explained_chk CHECK (difference = 0 OR btrim(COALESCE(explanation, '')) <> ''),
  CONSTRAINT recon_signoff_signed_chk CHECK ((status = 'signed_off') = (signed_off_by IS NOT NULL AND signed_off_at IS NOT NULL)),
  CONSTRAINT recon_signoff_four_eyes_chk CHECK (signed_off_by IS NULL OR signed_off_by <> prepared_by)
);
CREATE INDEX IF NOT EXISTS idx_recon_signoff_module ON property.recon_signoff (module, as_at DESC);

DROP TRIGGER IF EXISTS trg_audit_recon_schedule ON property.recon_schedule;
CREATE TRIGGER trg_audit_recon_schedule AFTER INSERT OR UPDATE OR DELETE ON property.recon_schedule
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('module', '');
DROP TRIGGER IF EXISTS trg_audit_recon_signoff ON property.recon_signoff;
CREATE TRIGGER trg_audit_recon_signoff AFTER INSERT OR UPDATE OR DELETE ON property.recon_signoff
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
