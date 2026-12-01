-- =============================================================================
-- 0350  FRINGE BENEFITS TAX: THE REGISTER, THE CALCULATION AND THE RETURN
--
-- Requirements list v0.1, Release 1, M05 WP03.13: FBT calculation, reporting
-- and the data for the annual return, drawing on payroll, plant and payables.
--
-- The FBT year runs 1 April to 31 March. Each benefit provided to an employee
-- in the year is a row: a car (statutory formula or operating cost), an expense
-- payment, a property benefit, entertainment, a loan, housing or anything
-- else. LGERP works out the taxable value, which gross-up applies (type 1 where
-- the council can claim a GST credit on the benefit, type 2 where it cannot),
-- the FBT payable, and each employee's reportable fringe benefits amount.
--
-- The rates live in property.fbt_year so a change in the law is a row, not a
-- build. Seeded with the ATO's published rates for the years ending 31 March
-- 2026 and 2027 (FBT rate 47%, type 1 2.0802, type 2 1.8868). The 20%
-- statutory fraction for cars and the $2,000 reporting threshold are the
-- long-standing values; the council confirms each year's rates before lodging.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.fbt_year (
  year_end          date PRIMARY KEY,
  fbt_rate          numeric(6,4) NOT NULL,
  type1_gross_up    numeric(8,4) NOT NULL,
  type2_gross_up    numeric(8,4) NOT NULL,
  statutory_fraction numeric(6,4) NOT NULL DEFAULT 0.20,
  reporting_threshold numeric(10,2) NOT NULL DEFAULT 2000,
  notes             text,
  CONSTRAINT fbt_year_end_chk CHECK (extract(month FROM year_end) = 3 AND extract(day FROM year_end) = 31)
);
INSERT INTO property.fbt_year (year_end, fbt_rate, type1_gross_up, type2_gross_up, notes) VALUES
  ('2026-03-31', 0.47, 2.0802, 1.8868, 'ATO, FBT rates and thresholds for 2026.'),
  ('2027-03-31', 0.47, 2.0802, 1.8868, 'ATO, FBT rates and thresholds, year ending 31 March 2027.')
ON CONFLICT (year_end) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.fbt_benefit (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  year_end              date NOT NULL REFERENCES property.fbt_year(year_end),
  employee_id           uuid NOT NULL REFERENCES property.employee(id),
  benefit_type          text NOT NULL,
  method                text NOT NULL DEFAULT 'actual',
  description           text NOT NULL,
  plant_id              uuid REFERENCES property.plant(id) ON DELETE SET NULL,
  ap_invoice_id         uuid REFERENCES property.ap_invoice(id) ON DELETE SET NULL,
  base_value            numeric(14,2),
  days_available        int,
  operating_costs       numeric(14,2),
  business_use_percent  numeric(5,2),
  gross_value           numeric(14,2),
  employee_contribution numeric(14,2) NOT NULL DEFAULT 0,
  gst_creditable        boolean NOT NULL DEFAULT true,
  exempt                boolean NOT NULL DEFAULT false,
  exempt_reason         text,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fbt_type_chk CHECK (benefit_type IN ('car', 'expense_payment', 'property', 'entertainment', 'loan', 'housing', 'residual', 'other')),
  CONSTRAINT fbt_method_chk CHECK (method IN ('statutory', 'operating_cost', 'actual')),
  CONSTRAINT fbt_car_method_chk CHECK ((benefit_type = 'car') = (method IN ('statutory', 'operating_cost'))),
  CONSTRAINT fbt_statutory_chk CHECK (method <> 'statutory' OR (base_value IS NOT NULL AND days_available IS NOT NULL)),
  CONSTRAINT fbt_operating_chk CHECK (method <> 'operating_cost' OR (operating_costs IS NOT NULL AND business_use_percent IS NOT NULL)),
  CONSTRAINT fbt_actual_chk CHECK (method <> 'actual' OR gross_value IS NOT NULL),
  CONSTRAINT fbt_days_chk CHECK (days_available IS NULL OR days_available BETWEEN 0 AND 366),
  CONSTRAINT fbt_bus_chk CHECK (business_use_percent IS NULL OR business_use_percent BETWEEN 0 AND 100),
  CONSTRAINT fbt_exempt_chk CHECK (NOT exempt OR btrim(COALESCE(exempt_reason, '')) <> '')
);
CREATE INDEX IF NOT EXISTS idx_fbt_benefit_year ON property.fbt_benefit (year_end, employee_id);

DROP TRIGGER IF EXISTS trg_audit_fbt_benefit ON property.fbt_benefit;
CREATE TRIGGER trg_audit_fbt_benefit AFTER INSERT OR UPDATE OR DELETE ON property.fbt_benefit
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_fbt_year ON property.fbt_year;
CREATE TRIGGER trg_audit_fbt_year AFTER INSERT OR UPDATE OR DELETE ON property.fbt_year
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('year_end', '');
