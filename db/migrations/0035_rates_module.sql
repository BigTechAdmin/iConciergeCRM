-- =============================================================================
-- 0035_rates_module.sql  —  Rates module, Phase 1: the rating foundation.
--
-- Design notes (per the brief):
--   * A rate ASSESSMENT has ONE permanent, unique assessment number that is NOT
--     tied to a financial year. The assessment links to a property and to a
--     ratepayer (customer).
--   * Rates are raised PER FINANCIAL YEAR against that assessment. Every year's
--     charges are stored (assessment_charge), giving a full multi-year history
--     (we seed 7 years). Nothing is overwritten year to year.
--   * The rating rules are configurable: rating categories, charge/levy types and
--     the per-year rate configuration (rate-in-$, base amount, minimum) all live
--     in data, not code — so a council (or another state) can be configured
--     without a code change.
-- =============================================================================

-- ---- Permanent assessment number (no financial year in it) ------------------
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
    ('RATE_ASSESSMENT_NUMBER', 'Rate Assessment Number', '', 10000001, 8)
ON CONFLICT (code) DO NOTHING;

-- ---- Financial (rating) years -----------------------------------------------
CREATE TABLE IF NOT EXISTS property.financial_year (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code              text UNIQUE NOT NULL,             -- e.g. '2025/26'
  label             text NOT NULL,                    -- e.g. '2025/2026 Rating Year'
  start_date        date NOT NULL,
  end_date          date NOT NULL,
  status            text NOT NULL DEFAULT 'open',      -- future | open | closed
  rate_peg_percent  numeric,                          -- NSW IPART rate peg for the year
  is_current        boolean NOT NULL DEFAULT false,
  jurisdiction      text NOT NULL DEFAULT 'NSW',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT financial_year_status_chk CHECK (status IN ('future','open','closed'))
);
-- only one current year at a time
CREATE UNIQUE INDEX IF NOT EXISTS uq_financial_year_current ON property.financial_year (is_current) WHERE is_current;

-- ---- Rating categories (unlimited, configurable) ----------------------------
CREATE TABLE IF NOT EXISTS property.rating_category (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code              text UNIQUE NOT NULL,
  name              text NOT NULL,
  jurisdiction      text NOT NULL DEFAULT 'NSW',
  description       text,
  is_active         boolean NOT NULL DEFAULT true,
  sort_order        int NOT NULL DEFAULT 100,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- ---- Charge / levy types (configurable) -------------------------------------
CREATE TABLE IF NOT EXISTS property.rate_charge (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code              text UNIQUE NOT NULL,
  name              text NOT NULL,
  charge_kind       text NOT NULL DEFAULT 'general',   -- general | differential | municipal | service | special | environmental | waste | water | sewer | drainage | fire | esl | transport | other
  calc_method       text NOT NULL DEFAULT 'ad_valorem',-- ad_valorem | base | minimum | fixed | per_area | tiered
  value_basis       text,                              -- land_value | site_value | civ | grv | uv (which valuation drives ad valorem)
  unit              text,                              -- e.g. 'per service', 'per m²'
  is_active         boolean NOT NULL DEFAULT true,
  jurisdiction      text NOT NULL DEFAULT 'NSW',
  sort_order        int NOT NULL DEFAULT 100,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_charge_kind_chk CHECK (charge_kind IN
    ('general','differential','municipal','service','special','environmental','waste','water','sewer','drainage','fire','esl','transport','other')),
  CONSTRAINT rate_charge_method_chk CHECK (calc_method IN ('ad_valorem','base','minimum','fixed','per_area','tiered'))
);

-- ---- Per-year rate configuration (the rules for a year × category × charge) --
CREATE TABLE IF NOT EXISTS property.rate_config (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_year_id  uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  rating_category_id uuid NOT NULL REFERENCES property.rating_category(id) ON DELETE CASCADE,
  rate_charge_id     uuid NOT NULL REFERENCES property.rate_charge(id) ON DELETE CASCADE,
  ad_valorem         boolean NOT NULL DEFAULT true,
  rate_in_dollar     numeric,                          -- cents-in-$ expressed as a decimal (e.g. 0.00234)
  base_amount        numeric,                          -- fixed base attached to the ad valorem
  minimum_amount     numeric,                          -- min rate floor
  fixed_amount       numeric,                          -- for fixed/service charges
  value_basis        text,                             -- overrides the charge's default basis if set
  notes              text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_rate_config UNIQUE (financial_year_id, rating_category_id, rate_charge_id)
);
CREATE INDEX IF NOT EXISTS idx_rate_config_year ON property.rate_config (financial_year_id);

-- ---- Extend the assessment: ratepayer, category, status, effective date -----
ALTER TABLE property.rate_assessment
  ADD COLUMN IF NOT EXISTS ratepayer_customer_id uuid REFERENCES property.customer(id),
  ADD COLUMN IF NOT EXISTS rating_category_id    uuid REFERENCES property.rating_category(id),
  ADD COLUMN IF NOT EXISTS status                text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS effective_date        date,
  ADD COLUMN IF NOT EXISTS valuation_number      text,
  ADD COLUMN IF NOT EXISTS notes                 text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rate_assessment_status_chk') THEN
    ALTER TABLE property.rate_assessment
      ADD CONSTRAINT rate_assessment_status_chk CHECK (status IN ('active','inactive','proposed','cancelled'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_rate_assessment_ratepayer ON property.rate_assessment (ratepayer_customer_id);

-- ---- Charges raised against an assessment, per financial year (the history) --
CREATE TABLE IF NOT EXISTS property.assessment_charge (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id      uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  financial_year_id  uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  rate_charge_id     uuid NOT NULL REFERENCES property.rate_charge(id),
  rating_category_id uuid REFERENCES property.rating_category(id),
  value_used         numeric,                          -- the valuation the ad valorem was applied to
  rate_in_dollar     numeric,
  base_amount        numeric,
  minimum_applied    boolean NOT NULL DEFAULT false,
  amount             numeric NOT NULL DEFAULT 0,        -- the charge raised
  calc_detail        jsonb NOT NULL DEFAULT '{}'::jsonb,-- how it was worked out (for transparency/audit)
  raised_at          timestamptz NOT NULL DEFAULT now(),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_assessment_charge_asmt ON property.assessment_charge (assessment_id, financial_year_id);
CREATE INDEX IF NOT EXISTS idx_assessment_charge_year ON property.assessment_charge (financial_year_id);

-- ---- Timestamps ----------------------------------------------------------------
CREATE TRIGGER trg_finyear_ts   BEFORE INSERT OR UPDATE ON property.financial_year  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_ratecat_ts   BEFORE INSERT OR UPDATE ON property.rating_category FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_ratechg_ts   BEFORE INSERT OR UPDATE ON property.rate_charge     FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_ratecfg_ts   BEFORE INSERT OR UPDATE ON property.rate_config     FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- ---- Audit (immutable history of every change) ---------------------------------
DROP TRIGGER IF EXISTS trg_audit_rate_assessment ON property.rate_assessment;
CREATE TRIGGER trg_audit_rate_assessment AFTER INSERT OR UPDATE OR DELETE
  ON property.rate_assessment FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_assessment_charge ON property.assessment_charge;
CREATE TRIGGER trg_audit_assessment_charge AFTER INSERT OR UPDATE OR DELETE
  ON property.assessment_charge FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_rate_config ON property.rate_config;
CREATE TRIGGER trg_audit_rate_config AFTER INSERT OR UPDATE OR DELETE
  ON property.rate_config FOR EACH ROW EXECUTE FUNCTION audit.log_change();
