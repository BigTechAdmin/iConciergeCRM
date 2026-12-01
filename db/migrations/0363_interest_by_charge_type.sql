-- =============================================================================
-- 0363  PENALTY INTEREST BY CHARGE TYPE
--
-- Requirements list v0.1, Release 2, M06 WP01.11: penalty interest on overdue
-- rates and other charges (ESL, bins, pool fees, legal and recovery fees) with
-- a treatment that can differ by charge type.
--
-- A charge can be exempt from penalty interest, or carry its own rate instead
-- of the year's. The council also chooses whether interest is charged on
-- legal and recovery fees, and on interest already charged. Left as shipped,
-- nothing changes: every charge at the year's rate, legal fees and interest
-- included, exactly as before.
-- =============================================================================
ALTER TABLE property.rate_charge
  ADD COLUMN IF NOT EXISTS interest_exempt       boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS interest_rate_percent numeric;
DO $$ BEGIN
  ALTER TABLE property.rate_charge ADD CONSTRAINT rate_charge_interest_chk CHECK (interest_rate_percent IS NULL OR (interest_rate_percent >= 0 AND interest_rate_percent <= 30));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE property.rates_settings
  ADD COLUMN IF NOT EXISTS interest_on_legal_fees boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS interest_on_interest   boolean NOT NULL DEFAULT true;

-- The instalment fee and interest are not themselves overdue rates.
UPDATE property.rate_charge SET interest_exempt = true WHERE code IN ('INST_FEE', 'INST_INT');
