/* =============================================================================
 * 0400 STATUTORY AND MANAGEMENT REPORTING: NATURE AND TYPE, PROGRAMS, AND
 * FINANCE DASHBOARDS (M20 WP16.01 to WP16.17)
 *
 * NATURE AND TYPE. Each income and expense account says which line of the WA
 * model statements it belongs to (rates, operating grants, fees and charges,
 * interest, other revenue; employee costs, materials and contracts, utilities,
 * depreciation, finance costs, insurance, other expenditure; and the capital
 * grants and disposal results that sit below the operating result). The
 * Statement of Financial Activity, the statement of comprehensive income by
 * nature and type, and the monthly report are all built from it. Accounts are
 * given a sensible default, which the council's finance team confirms.
 *
 * PROGRAMS. Each cost centre says which WA program (function and activity) it
 * belongs to: governance, general purpose funding, law order and public
 * safety, health, education and welfare, housing, community amenities,
 * recreation and culture, transport, economic services, other property and
 * services. Reports by function and activity read it.
 *
 * MATERIAL VARIANCE. The Statement of Financial Activity flags a variance as
 * material over the council's adopted threshold (a percentage and an amount),
 * as Regulation 34(5) requires a council to set each year.
 *
 * DASHBOARDS. An officer can build their own finance dashboard from a
 * catalogue of measures; every tile drills down to the transactions behind it.
 * ========================================================================== */
ALTER TABLE property.gl_account ADD COLUMN IF NOT EXISTS wa_nature text;
ALTER TABLE property.gl_account DROP CONSTRAINT IF EXISTS gl_account_wa_nature_chk;
ALTER TABLE property.gl_account ADD CONSTRAINT gl_account_wa_nature_chk CHECK (wa_nature IS NULL OR wa_nature IN
  ('rates','grants_operating','fees_charges','interest','other_revenue','employee_costs','materials_contracts','utilities','depreciation','finance_costs','insurance','other_expenditure','grants_capital','profit_disposal','loss_disposal'));
ALTER TABLE property.gl_account ADD COLUMN IF NOT EXISTS is_interest_income boolean NOT NULL DEFAULT false;

ALTER TABLE property.gl_cost_centre ADD COLUMN IF NOT EXISTS wa_program text;
ALTER TABLE property.gl_cost_centre DROP CONSTRAINT IF EXISTS gl_cost_centre_wa_program_chk;
ALTER TABLE property.gl_cost_centre ADD CONSTRAINT gl_cost_centre_wa_program_chk CHECK (wa_program IS NULL OR wa_program IN
  ('governance','general_purpose_funding','law_order_public_safety','health','education_welfare','housing','community_amenities','recreation_culture','transport','economic_services','other_property_services'));

CREATE TABLE IF NOT EXISTS property.reporting_settings (
  id                         int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  material_variance_percent  numeric NOT NULL DEFAULT 10,
  material_variance_amount   numeric NOT NULL DEFAULT 10000,
  list_of_payments_note      text,
  updated_at                 timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.reporting_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS property.finance_dashboard (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid REFERENCES platform.app_user(id) ON DELETE CASCADE,
  name        text NOT NULL,
  tiles       jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_shared   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['reporting_settings','finance_dashboard'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
