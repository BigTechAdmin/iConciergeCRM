-- =============================================================================
-- 0105_ar_dunning.sql — sundry-debtor dunning (collections). A dunning run
-- scans overdue AR invoices, assigns each overdue debtor a stage from the
-- oldest overdue days, and records an action per debtor (optionally emailing a
-- statement/notice). Purely a collections workflow — no GL impact — so it sits
-- alongside the AR ledger without touching reconciliation. Idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.ar_dunning_run (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_date       date NOT NULL DEFAULT current_date,
  min_stage      text,                              -- lowest stage included in the run
  debtors_count  int  NOT NULL DEFAULT 0,
  total_amount   numeric NOT NULL DEFAULT 0,
  emailed_count  int  NOT NULL DEFAULT 0,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.ar_dunning_action (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id         uuid REFERENCES property.ar_dunning_run(id) ON DELETE CASCADE,
  debtor_id      uuid NOT NULL REFERENCES property.ar_debtor(id) ON DELETE CASCADE,
  stage          text NOT NULL DEFAULT 'reminder',  -- reminder|first_notice|final_notice|referred
  balance        numeric NOT NULL DEFAULT 0,        -- overdue balance at the time
  oldest_days    int NOT NULL DEFAULT 0,            -- days past due of the oldest open invoice
  method         text NOT NULL DEFAULT 'recorded',  -- recorded|email
  email          text,
  status         text NOT NULL DEFAULT 'recorded',  -- recorded|sent|failed
  note           text,
  action_date    date NOT NULL DEFAULT current_date,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ar_dunning_action_debtor ON property.ar_dunning_action (debtor_id, action_date DESC);
CREATE INDEX IF NOT EXISTS idx_ar_dunning_action_run    ON property.ar_dunning_action (run_id);
