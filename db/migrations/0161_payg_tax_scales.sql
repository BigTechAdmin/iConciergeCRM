-- =============================================================================
-- 0161 — PAYG withholding tax scales (ATO Schedule 1 — Statement of formulas).
-- Replaces the earlier flat-rate PAYG placeholder with the real ATO coefficient
-- method: withholding y = a*x - b, where x is the (weekly-equivalent) earnings.
-- Coefficients are stored as maintainable reference data, versioned by the date
-- they take effect, so payroll staff can load a new financial year's scales
-- without a code change. Idempotent.
-- =============================================================================

-- Which tax scale applies to each employee (2 = tax-free threshold claimed, the
-- default for most residents; 1 = no tax-free threshold; 3 = foreign resident;
-- 5/6 = full/half Medicare levy exemption).
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS tax_scale smallint NOT NULL DEFAULT 2;

CREATE TABLE IF NOT EXISTS property.payg_coefficient (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  effective_from date NOT NULL,                 -- financial-year start this set applies from
  scale          smallint NOT NULL,             -- ATO scale number (1,2,3,5,6)
  bracket        smallint NOT NULL,             -- 1-based order within the scale
  earnings_lt    numeric(12,2) NOT NULL,        -- upper bound: applies when weekly x < this
  coeff_a        numeric(10,4) NOT NULL,        -- 'a' in y = a*x - b
  coeff_b        numeric(12,4) NOT NULL,        -- 'b' in y = a*x - b
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payg_coeff_unq UNIQUE (effective_from, scale, bracket)
);
CREATE INDEX IF NOT EXISTS idx_payg_coeff_lookup ON property.payg_coefficient(effective_from, scale, bracket);

-- timestamps + audit on the mutable table
DO $$
BEGIN
  EXECUTE 'DROP TRIGGER IF EXISTS trg_payg_coefficient_ts ON property.payg_coefficient';
  EXECUTE 'CREATE TRIGGER trg_payg_coefficient_ts BEFORE INSERT OR UPDATE ON property.payg_coefficient FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()';
  EXECUTE 'DROP TRIGGER IF EXISTS trg_audit_payg_coefficient ON property.payg_coefficient';
  EXECUTE 'CREATE TRIGGER trg_audit_payg_coefficient AFTER INSERT OR UPDATE OR DELETE ON property.payg_coefficient FOR EACH ROW EXECUTE FUNCTION audit.log_change()';
END $$;
