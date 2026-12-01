-- =============================================================================
-- 0365  ONE-OFF LAND CHARGES RAISED ONTO A RATE ASSESSMENT
--
-- Requirements list v0.1, Release 2, M06 WP01.13: one-off charges against the
-- land, such as the cost of a hazard reduction burn or firebreak works the
-- council carried out on a property, each with its own fee, its own income
-- account and its own interest treatment, raised onto the assessment.
--
-- A TYPE is the council's catalogue entry: the fee it usually charges (which
-- the officer can change when raising), the income account it is posted to,
-- and whether overdue amounts of it attract penalty interest, at the year's
-- rate or a rate of its own.
--
-- RAISING one posts a 'land_charge' transaction on the assessment, naming the
-- type, so it is in the balance, the statement and the ledger like any other
-- amount owed. It forms its own bucket in the balance breakdown ('land'), paid
-- in the council's allocation order, and the rates GL run posts it debit the
-- rates debtors and credit the type's income account. A charge raised in error
-- is reversed by an equal and opposite land charge, never deleted.
--
-- The two sample types are seeded inactive with no fee: the council sets the
-- fee and the account before using them.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.land_charge_type (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  text NOT NULL UNIQUE,
  name                  text NOT NULL,
  description           text,
  default_amount        numeric(14,2),
  income_account_id     uuid REFERENCES property.gl_account(id),
  interest_exempt       boolean NOT NULL DEFAULT false,
  interest_rate_percent numeric(6,3),
  is_active             boolean NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT land_charge_rate_chk CHECK (interest_rate_percent IS NULL OR (interest_rate_percent >= 0 AND interest_rate_percent <= 30))
);

ALTER TABLE property.assessment_transaction
  ADD COLUMN IF NOT EXISTS land_charge_type_id uuid REFERENCES property.land_charge_type(id),
  ADD COLUMN IF NOT EXISTS reverses_id uuid REFERENCES property.assessment_transaction(id);
ALTER TABLE property.assessment_transaction DROP CONSTRAINT IF EXISTS assessment_txn_type_chk;
ALTER TABLE property.assessment_transaction
  ADD CONSTRAINT assessment_txn_type_chk CHECK (txn_type IN ('payment','writeoff','interest','adjustment','refund','legal_fee','land_charge'));
CREATE INDEX IF NOT EXISTS idx_assessment_txn_land ON property.assessment_transaction (land_charge_type_id) WHERE land_charge_type_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_assessment_txn_reverses ON property.assessment_transaction (reverses_id) WHERE reverses_id IS NOT NULL;

INSERT INTO property.land_charge_type (code, name, description, is_active) VALUES
  ('HRBURN', 'Hazard reduction burn', 'The cost of a hazard reduction burn the council carried out on the land.', false),
  ('FIREBREAK', 'Firebreak works', 'The cost of firebreak works the council carried out on the land after the owner did not.', false)
ON CONFLICT (code) DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_land_charge_type ON property.land_charge_type;
CREATE TRIGGER trg_audit_land_charge_type AFTER INSERT OR UPDATE OR DELETE ON property.land_charge_type FOR EACH ROW EXECUTE FUNCTION audit.log_change();
