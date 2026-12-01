-- =============================================================================
-- 0362  WA INSTALMENT ADMINISTRATION FEE AND INSTALMENT INTEREST
--
-- Requirements list v0.1, Release 2, M06 WP01.10: instalment plans (two or
-- four instalments) with the administration fee and the instalment interest
-- worked out automatically.
--
-- A plan can carry an administration fee for each instalment after the first
-- and an interest rate charged on what is left to pay after the first
-- instalment, for the time each remaining instalment is outstanding. Both are
-- raised once a year as charges on the assessment, recording how much belongs
-- to each instalment, and the instalments then carry them: the first
-- instalment carries none of either.
-- =============================================================================
ALTER TABLE property.instalment_plan
  ADD COLUMN IF NOT EXISTS admin_fee             numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS interest_rate_percent numeric NOT NULL DEFAULT 0;
DO $$ BEGIN
  ALTER TABLE property.instalment_plan ADD CONSTRAINT instalment_plan_charges_chk CHECK (admin_fee >= 0 AND interest_rate_percent >= 0 AND interest_rate_percent <= 20);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

INSERT INTO property.rate_charge (code, name, charge_kind, calc_method, jurisdiction, is_active, sort_order) VALUES
  ('INST_FEE', 'Instalment administration fee', 'other', 'fixed', 'WA', true, 950),
  ('INST_INT', 'Instalment interest', 'other', 'fixed', 'WA', true, 951)
ON CONFLICT (code) DO NOTHING;
