-- =============================================================================
-- 0039_rates_rebates.sql  —  Rates Tier-1 #1: Pensioner & special rebates.
--
-- Adds a configurable rebate/concession engine (mirrors Civica Authority's
-- "Pensioner and Special Rebates Maintenance"):
--   * rate_rebate            — rebate group definitions (pensioner / special),
--                              percentage and/or flat, capped, with a government
--                              vs council funding split (for reporting / GL).
--   * rate_config.rebate_eligible — whether a charge line can be rebated
--                              (NSW: ordinary rates + domestic waste, not
--                              stormwater).
--   * rate_assessment.rebate_id   — the rebate granted to an assessment.
--   * assessment_charge rebate columns — the rebate applied to each charge line,
--                              split into the government- and council-funded
--                              portions, so the net owing and the funding split
--                              are both auditable.
--
-- The gross charge (amount) is never overwritten; net owing = amount - rebate.
-- =============================================================================

-- ---- Rebate group definitions ------------------------------------------------
CREATE TABLE IF NOT EXISTS property.rate_rebate (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                     text UNIQUE NOT NULL,
  name                     text NOT NULL,
  rebate_type              text NOT NULL DEFAULT 'pensioner',   -- pensioner | special | extra_pension
  calc_basis               text NOT NULL DEFAULT 'percentage',  -- percentage | flat | combination
  percent                  numeric,                             -- % of eligible rates (e.g. 50.00)
  max_amount               numeric,                             -- cap on the total rebate (e.g. 250.00)
  flat_amount              numeric,                             -- flat rebate / the flat part of a combination
  government_share_percent numeric NOT NULL DEFAULT 0,          -- portion of the rebate funded by government (NSW pensioner ≈ 55%)
  pro_rata                 boolean NOT NULL DEFAULT false,      -- pro-rata by eligibility period (else full-year)
  is_active                boolean NOT NULL DEFAULT true,
  jurisdiction             text NOT NULL DEFAULT 'NSW',
  notes                    text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_rebate_type_chk  CHECK (rebate_type IN ('pensioner','special','extra_pension')),
  CONSTRAINT rate_rebate_basis_chk CHECK (calc_basis IN ('percentage','flat','combination'))
);

-- ---- Which charges a rebate can apply to (per year × category × charge) ------
ALTER TABLE property.rate_config
  ADD COLUMN IF NOT EXISTS rebate_eligible boolean NOT NULL DEFAULT false;

-- ---- The rebate granted to an assessment ------------------------------------
ALTER TABLE property.rate_assessment
  ADD COLUMN IF NOT EXISTS rebate_id uuid REFERENCES property.rate_rebate(id);
CREATE INDEX IF NOT EXISTS idx_rate_assessment_rebate ON property.rate_assessment (rebate_id);

-- ---- The rebate applied to each raised charge line --------------------------
ALTER TABLE property.assessment_charge
  ADD COLUMN IF NOT EXISTS rebate_eligible boolean NOT NULL DEFAULT false,  -- snapshot of eligibility at raise time
  ADD COLUMN IF NOT EXISTS rebate_amount   numeric NOT NULL DEFAULT 0,       -- total rebate applied to this line
  ADD COLUMN IF NOT EXISTS rebate_gov      numeric NOT NULL DEFAULT 0,       -- government-funded portion
  ADD COLUMN IF NOT EXISTS rebate_council  numeric NOT NULL DEFAULT 0;       -- council-funded portion

-- ---- Timestamps + audit ------------------------------------------------------
CREATE TRIGGER trg_raterebate_ts BEFORE INSERT OR UPDATE ON property.rate_rebate FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

DROP TRIGGER IF EXISTS trg_audit_rate_rebate ON property.rate_rebate;
CREATE TRIGGER trg_audit_rate_rebate AFTER INSERT OR UPDATE OR DELETE
  ON property.rate_rebate FOR EACH ROW EXECUTE FUNCTION audit.log_change();
