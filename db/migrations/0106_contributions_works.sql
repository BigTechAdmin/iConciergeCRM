-- =============================================================================
-- 0106_contributions_works.sql — developer-contributions works schedule and the
-- annual Contributions Statement backing data. A works schedule lists the works
-- a s7.11/s7.12 plan will deliver (the "works program"); expenditure can be tied
-- to a work item; and interest earned on pooled contributions is recorded per
-- plan per financial year so the annual statement reconciles opening + received
-- + interest − spent = closing (held) balance. Idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.contribution_work (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id             uuid NOT NULL REFERENCES property.contribution_plan(id) ON DELETE CASCADE,
  work_ref            text,
  description         text NOT NULL,
  category            text,                              -- open_space|roads|drainage|community_facilities|traffic|other
  estimated_cost      numeric NOT NULL DEFAULT 0,
  contribution_funded numeric NOT NULL DEFAULT 0,        -- portion to be funded from contributions
  other_funding       numeric NOT NULL DEFAULT 0,        -- grants/loans/general revenue
  expected_year       text,                              -- e.g. '2026/27'
  status              text NOT NULL DEFAULT 'planned',   -- planned|in_progress|completed|deferred
  actual_cost         numeric NOT NULL DEFAULT 0,
  notes               text,
  sort_order          int NOT NULL DEFAULT 100,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contribution_work_plan ON property.contribution_work (plan_id, sort_order);

ALTER TABLE property.contribution_expenditure
  ADD COLUMN IF NOT EXISTS work_id uuid REFERENCES property.contribution_work(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS property.contribution_interest (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id        uuid NOT NULL REFERENCES property.contribution_plan(id) ON DELETE CASCADE,
  financial_year text NOT NULL,                          -- '2025/26'
  amount         numeric NOT NULL DEFAULT 0,
  earned_date    date,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, financial_year)
);
