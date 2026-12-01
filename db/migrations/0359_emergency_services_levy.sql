-- =============================================================================
-- 0359  THE EMERGENCY SERVICES LEVY (WA)
--
-- Requirements list v0.1, Release 2, M06 WP01.07 (levy, collect and remit the
-- ESL to DFES), WP01.19 (ESL payable reconciliation) and WP01.25 (ESL levy
-- report).
--
-- THE LEVY. Each property is in an ESL category, which DFES sets by where it
-- is. For each year and category DFES publishes a rate in the dollar on GRV
-- with a minimum and a maximum, and a fixed charge for properties rated on UV
-- (which differs between rural and mining land in the same category; a
-- property can carry its own UV class). The levy run raises the ESL on the
-- ESL charge like any other line, so it appears on the notice, takes the
-- pensioner and seniors concession and is paid in the same instalments.
--
-- THE REMITTANCE. The council pays DFES what it has raised each quarter, less
-- the concessions (which the State refunds through the rebate claim) and less
-- what has been written off. Each quarter's remittance is recorded when it is
-- paid, and what has been raised but not yet remitted is the ESL payable.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.esl_category (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_year_id uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  code              text NOT NULL,
  name              text NOT NULL,
  grv_rate          numeric,
  grv_minimum       numeric,
  grv_maximum       numeric,
  uv_fixed          numeric,
  uv_mining_fixed   numeric,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_esl_category UNIQUE (financial_year_id, code),
  CONSTRAINT esl_category_money_chk CHECK (COALESCE(grv_rate, 0) >= 0 AND COALESCE(grv_minimum, 0) >= 0 AND COALESCE(grv_maximum, 0) >= 0 AND COALESCE(uv_fixed, 0) >= 0 AND COALESCE(uv_mining_fixed, 0) >= 0),
  CONSTRAINT esl_category_range_chk CHECK (grv_maximum IS NULL OR grv_minimum IS NULL OR grv_maximum >= grv_minimum)
);

ALTER TABLE property.rate_assessment
  ADD COLUMN IF NOT EXISTS esl_category_code text,
  ADD COLUMN IF NOT EXISTS esl_uv_class      text;
DO $$ BEGIN
  ALTER TABLE property.rate_assessment ADD CONSTRAINT rate_assessment_esl_uv_class_chk CHECK (esl_uv_class IS NULL OR esl_uv_class IN ('rural', 'mining'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS property.esl_remittance (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_year_id uuid NOT NULL REFERENCES property.financial_year(id),
  quarter           int NOT NULL,
  period_from       date NOT NULL,
  period_to         date NOT NULL,
  esl_raised        numeric NOT NULL DEFAULT 0,
  concessions       numeric NOT NULL DEFAULT 0,
  written_off       numeric NOT NULL DEFAULT 0,
  amount_payable    numeric NOT NULL DEFAULT 0,
  remitted_on       date,
  reference         text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  CONSTRAINT uq_esl_remittance UNIQUE (financial_year_id, quarter),
  CONSTRAINT esl_remittance_quarter_chk CHECK (quarter BETWEEN 1 AND 4)
);

-- The charge the levy raises it on, off until a WA council configures it.
INSERT INTO property.rate_charge (code, name, charge_kind, calc_method, jurisdiction, is_active, sort_order)
VALUES ('ESL', 'Emergency Services Levy', 'esl', 'fixed', 'WA', false, 900)
ON CONFLICT (code) DO NOTHING;
UPDATE property.rate_charge SET is_esl = true WHERE code = 'ESL';

DROP TRIGGER IF EXISTS trg_audit_esl_category ON property.esl_category;
CREATE TRIGGER trg_audit_esl_category AFTER INSERT OR UPDATE OR DELETE ON property.esl_category FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_esl_remittance ON property.esl_remittance;
CREATE TRIGGER trg_audit_esl_remittance AFTER INSERT OR UPDATE OR DELETE ON property.esl_remittance FOR EACH ROW EXECUTE FUNCTION audit.log_change();
