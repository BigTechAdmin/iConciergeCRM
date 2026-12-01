-- =============================================================================
-- 0358  RATING SCENARIOS: MODELLING, SENSITIVITY AND APPLYING ONE TO BILLING
--
-- Requirements list v0.1, Release 2, M06 WP01.05 (rates modelling with
-- sensitivity analysis, consistent with long-term financial planning) and
-- WP01.06 (several saved scenarios varying the rate in the dollar, minimum
-- payments and service charges, on GRV or UV valuations by category, with the
-- chosen one applied to the rating configuration for billing).
--
-- A scenario is a copy of a year's rating configuration that can be changed
-- freely: per category (and zone), per charge, the valuation basis, the rate in
-- the dollar, the minimum, the base amount and the fixed charge. It also holds
-- the assumptions a long-term plan reads: valuation growth, a yearly increase
-- in the rate and growth in the number of assessments, over a span of years.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.rate_scenario (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                   text NOT NULL,
  financial_year_id      uuid NOT NULL REFERENCES property.financial_year(id),
  notes                  text,
  valuation_growth_pct   numeric NOT NULL DEFAULT 0,
  yearly_increase_pct    numeric NOT NULL DEFAULT 0,
  assessment_growth_pct  numeric NOT NULL DEFAULT 0,
  projection_years       int NOT NULL DEFAULT 10,
  status                 text NOT NULL DEFAULT 'draft',
  created_by             uuid,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  applied_at             timestamptz,
  applied_by             uuid,
  CONSTRAINT rate_scenario_status_chk CHECK (status IN ('draft', 'applied', 'archived')),
  CONSTRAINT rate_scenario_years_chk CHECK (projection_years BETWEEN 1 AND 20),
  CONSTRAINT rate_scenario_pct_chk CHECK (valuation_growth_pct > -100 AND yearly_increase_pct > -100 AND assessment_growth_pct > -100)
);

CREATE TABLE IF NOT EXISTS property.rate_scenario_line (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id        uuid NOT NULL REFERENCES property.rate_scenario(id) ON DELETE CASCADE,
  rating_category_id uuid NOT NULL REFERENCES property.rating_category(id) ON DELETE CASCADE,
  rate_charge_id     uuid NOT NULL REFERENCES property.rate_charge(id) ON DELETE CASCADE,
  rating_zone_id     uuid REFERENCES property.rating_zone(id),
  value_basis        text,
  rate_in_dollar     numeric,
  base_amount        numeric,
  minimum_amount     numeric,
  fixed_amount       numeric,
  rebate_eligible    boolean NOT NULL DEFAULT false,
  CONSTRAINT rate_scenario_basis_chk CHECK (value_basis IS NULL OR value_basis IN ('grv', 'uv', 'land_value', 'site_value', 'civ', 'rateable')),
  CONSTRAINT rate_scenario_money_chk CHECK (COALESCE(rate_in_dollar, 0) >= 0 AND COALESCE(base_amount, 0) >= 0 AND COALESCE(minimum_amount, 0) >= 0 AND COALESCE(fixed_amount, 0) >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rate_scenario_line ON property.rate_scenario_line (scenario_id, rating_category_id, rate_charge_id, rating_zone_id) NULLS NOT DISTINCT;

DROP TRIGGER IF EXISTS trg_audit_rate_scenario ON property.rate_scenario;
CREATE TRIGGER trg_audit_rate_scenario AFTER INSERT OR UPDATE OR DELETE ON property.rate_scenario FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_rate_scenario_line ON property.rate_scenario_line;
CREATE TRIGGER trg_audit_rate_scenario_line AFTER INSERT OR UPDATE OR DELETE ON property.rate_scenario_line FOR EACH ROW EXECUTE FUNCTION audit.log_change();
