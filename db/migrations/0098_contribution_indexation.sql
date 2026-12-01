-- =============================================================================
-- 0098_contribution_indexation.sql
--
-- Developer-contribution indexation. NSW s7.11/s7.12 plans index the payable
-- contribution between the date it was levied (at consent) and the date it is
-- paid, by a published index (typically the quarterly Consumer Price Index). This
-- adds a quarterly index series and records, on payment, the index factor applied
-- and the actual amount collected. Idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.contribution_index (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_date  date NOT NULL UNIQUE,          -- the quarter the index value applies from
  label        text,                          -- e.g. 'Mar 2026'
  index_value  numeric NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE property.contribution_levy
  ADD COLUMN IF NOT EXISTS index_factor numeric,   -- factor applied at payment (1.0 = none)
  ADD COLUMN IF NOT EXISTS paid_amount  numeric;    -- amount actually collected (indexed)
