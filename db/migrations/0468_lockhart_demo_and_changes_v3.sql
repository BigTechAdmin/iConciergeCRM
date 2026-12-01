-- =============================================================================
-- 0468: what the Lockhart demonstration asked for (12 November 2026), and
-- Changes for Claude v3.
--
--   1. Interest holds: interest switched off on one assessment, or on every
--      assessment, for a stated period and reason (Tracy: "if I do a property
--      split ... I need to turn interest off and allow another 30 days").
--   2. Part of the land exempt: a share of an assessment's land under a
--      conservation agreement, so the ad valorem rate is on the rest only.
--   3. Linked assessments: several assessments held by one family or business
--      under different names, so one payment can be shared across them.
--   4. Funds on accounts, and interfund accounts: a journal touching accounts
--      in two funds balances each fund through its interfund accounts.
--   5. The payment type on every payment, for the bank reconciliation.
--   6. Road and other linear assets: dimensions, surface, hierarchy, start and
--      end with coordinates, and valuation by unit rate.
-- Every one of these is additive. Nothing that exists changes meaning: a
-- council that sets none of it gets exactly what it got before.
-- =============================================================================

-- ---- 1. Interest holds --------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.rate_interest_hold (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL means every assessment (an interest free period for the whole council).
  assessment_id uuid REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  from_date     date NOT NULL,
  to_date       date NOT NULL,
  reason        text NOT NULL,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  cancelled_at  timestamptz,
  cancelled_by  uuid,
  CONSTRAINT rate_interest_hold_dates_chk CHECK (to_date >= from_date),
  CONSTRAINT rate_interest_hold_reason_chk CHECK (length(btrim(reason)) > 0)
);
CREATE INDEX IF NOT EXISTS idx_rate_interest_hold_asmt ON property.rate_interest_hold (assessment_id) WHERE cancelled_at IS NULL;
DROP TRIGGER IF EXISTS trg_audit_rate_interest_hold ON property.rate_interest_hold;
CREATE TRIGGER trg_audit_rate_interest_hold AFTER INSERT OR UPDATE OR DELETE
  ON property.rate_interest_hold FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---- 2. Part of the land exempt ----------------------------------------------
ALTER TABLE property.rate_assessment ADD COLUMN IF NOT EXISTS part_exempt_percent numeric;
ALTER TABLE property.rate_assessment ADD COLUMN IF NOT EXISTS part_exempt_basis text;
ALTER TABLE property.rate_assessment ADD COLUMN IF NOT EXISTS part_exempt_area_ha numeric;
ALTER TABLE property.rate_assessment ADD COLUMN IF NOT EXISTS part_exempt_total_area_ha numeric;
ALTER TABLE property.rate_assessment ADD COLUMN IF NOT EXISTS part_exempt_reference text;
ALTER TABLE property.rate_assessment ADD COLUMN IF NOT EXISTS part_exempt_from date;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rate_assessment_part_exempt_chk') THEN
    ALTER TABLE property.rate_assessment ADD CONSTRAINT rate_assessment_part_exempt_chk
      CHECK (part_exempt_percent IS NULL OR (part_exempt_percent > 0 AND part_exempt_percent < 100));
  END IF;
END $$;

-- ---- 3. Linked assessments ------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.rate_assessment_group (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  note        text,
  -- How one payment is shared: in proportion to what each owes, or oldest debt first.
  allocation  text NOT NULL DEFAULT 'proportional',
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_assessment_group_alloc_chk CHECK (allocation IN ('proportional','oldest_first'))
);
CREATE TABLE IF NOT EXISTS property.rate_assessment_group_member (
  group_id      uuid NOT NULL REFERENCES property.rate_assessment_group(id) ON DELETE CASCADE,
  assessment_id uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  added_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, assessment_id)
);
-- One group per assessment: an assessment shared by two groups would make "the
-- group's payment" mean two different things.
CREATE UNIQUE INDEX IF NOT EXISTS uq_rate_assessment_group_member ON property.rate_assessment_group_member (assessment_id);
DROP TRIGGER IF EXISTS trg_audit_rate_assessment_group ON property.rate_assessment_group;
CREATE TRIGGER trg_audit_rate_assessment_group AFTER INSERT OR UPDATE OR DELETE
  ON property.rate_assessment_group FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---- 4. Funds on accounts, and interfund accounts ------------------------------
ALTER TABLE property.gl_account ADD COLUMN IF NOT EXISTS fund text;
ALTER TABLE property.gl_entry ADD COLUMN IF NOT EXISTS fund text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gl_account_fund_chk') THEN
    ALTER TABLE property.gl_account ADD CONSTRAINT gl_account_fund_chk CHECK (fund IS NULL OR fund IN ('general','water','sewer','dwm'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gl_entry_fund_chk') THEN
    ALTER TABLE property.gl_entry ADD CONSTRAINT gl_entry_fund_chk CHECK (fund IS NULL OR fund IN ('general','water','sewer','dwm'));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS property.gl_interfund (
  fund                text PRIMARY KEY,
  -- In the fund itself: "Due to / from the General Fund".
  fund_account_id     uuid NOT NULL REFERENCES property.gl_account(id),
  -- In the General Fund: "Due to / from this fund".
  general_account_id  uuid NOT NULL REFERENCES property.gl_account(id),
  updated_by          uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gl_interfund_fund_chk CHECK (fund IN ('water','sewer','dwm'))
);
DROP TRIGGER IF EXISTS trg_audit_gl_interfund ON property.gl_interfund;
CREATE TRIGGER trg_audit_gl_interfund AFTER INSERT OR UPDATE OR DELETE
  ON property.gl_interfund FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('fund', '');

-- ---- 5. The payment type on every payment ------------------------------------
ALTER TABLE property.payment_transaction ADD COLUMN IF NOT EXISTS payment_type text;
CREATE OR REPLACE FUNCTION property.payment_transaction_type() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.payment_type IS NULL OR btrim(NEW.payment_type) = '' THEN
    NEW.payment_type := COALESCE(
      (SELECT upper(f.fee_code::text) FROM property.fee_charge fc JOIN property.fee f ON f.id = fc.fee_id WHERE fc.id = NEW.fee_charge_id),
      NULLIF(upper(btrim(COALESCE(NEW.module_code, ''))), ''),
      'PAYMENT');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_payment_transaction_type ON property.payment_transaction;
CREATE TRIGGER trg_payment_transaction_type BEFORE INSERT ON property.payment_transaction
  FOR EACH ROW EXECUTE FUNCTION property.payment_transaction_type();
UPDATE property.payment_transaction t SET payment_type = COALESCE(
    (SELECT upper(f.fee_code::text) FROM property.fee_charge fc JOIN property.fee f ON f.id = fc.fee_id WHERE fc.id = t.fee_charge_id),
    NULLIF(upper(btrim(COALESCE(t.module_code, ''))), ''), 'PAYMENT')
 WHERE t.payment_type IS NULL;

-- ---- 6. Road and other linear assets -----------------------------------------
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS road_hierarchy text;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS surface_type text;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS length_m numeric;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS width_m numeric;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS area_m2 numeric;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS start_chainage_m numeric;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS end_chainage_m numeric;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS start_description text;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS end_description text;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS start_lat numeric;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS start_lng numeric;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS end_lat numeric;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS end_lng numeric;
-- Valuation by unit rate: quantity (in the unit) x the rate per unit.
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS unit_rate numeric;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS unit_rate_basis text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_unit_rate_basis_chk') THEN
    ALTER TABLE property.asset ADD CONSTRAINT asset_unit_rate_basis_chk CHECK (unit_rate_basis IS NULL OR unit_rate_basis IN ('m2','m','each'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_coords_chk') THEN
    ALTER TABLE property.asset ADD CONSTRAINT asset_coords_chk CHECK (
      (start_lat IS NULL OR start_lat BETWEEN -90 AND 90) AND (end_lat IS NULL OR end_lat BETWEEN -90 AND 90)
      AND (start_lng IS NULL OR start_lng BETWEEN -180 AND 180) AND (end_lng IS NULL OR end_lng BETWEEN -180 AND 180));
  END IF;
END $$;
-- Which revaluation batch (a spreadsheet loaded for a whole class) a revaluation came from.
ALTER TABLE property.asset_revaluation ADD COLUMN IF NOT EXISTS batch text;

-- The payment type also rides on the gateway request, so a hosted page (eWAY)
-- can show it to the bank with the payment.
ALTER TABLE property.gateway_request ADD COLUMN IF NOT EXISTS payment_type text;
