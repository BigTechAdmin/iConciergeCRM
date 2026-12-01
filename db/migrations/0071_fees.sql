-- =============================================================================
-- 0071_fees.sql  —  cross-module Fees & Charges module.
--
-- A council adopts a Fees & Charges schedule each financial year. Fees live in
-- one catalogue but belong to different modules (certificates, animals, health,
-- planning, hall hire, property, ...). Amounts are held PER financial year in
-- fee_schedule, so the schedule can be rolled forward into the next year (with
-- an indexation %). Fees can be flat, per-unit (x quantity) or a refundable
-- BOND (a held liability, not revenue). A fee_charge is one fee applied to a
-- payer / source record — the link point that payments attach to.
-- =============================================================================

-- GL: a liability account to hold refundable bonds & deposits (not revenue).
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES
  ('2500', 'Bonds & Deposits Held', 'liability', 'credit', false, 250, '2000')
ON CONFLICT (code) DO NOTHING;

-- Numbering for fee charges.
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('FEE_CHARGE_NUMBER', 'Fee Charge Number', 'FC', 1, 6)
ON CONFLICT (code) DO NOTHING;

-- --- Fee categories (grouping, optionally per module) ------------------------
CREATE TABLE IF NOT EXISTS property.fee_category (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         citext UNIQUE NOT NULL,
  name         text NOT NULL,
  module_code  text NOT NULL DEFAULT 'general',   -- property|rates|certificates|requests|health|animals|planning|bookings|general
  sort_order   integer NOT NULL DEFAULT 100,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- --- Fee master (definition; amounts are per-year in fee_schedule) -----------
CREATE TABLE IF NOT EXISTS property.fee (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fee_code       citext UNIQUE NOT NULL,
  name           text NOT NULL,
  description    text,
  category_id    uuid REFERENCES property.fee_category(id) ON DELETE SET NULL,
  module_code    text NOT NULL DEFAULT 'general',
  fee_kind       text NOT NULL DEFAULT 'flat',        -- flat | per_unit | bond
  unit_label     text,                                -- 'per hour','per page','per animal' (per_unit)
  gst_treatment  text NOT NULL DEFAULT 'gst_free',    -- gst | gst_free | input_taxed
  gl_account_code text,                               -- revenue account (fees) / liability (bonds)
  is_statutory   boolean NOT NULL DEFAULT false,      -- statutory (set by regulation) vs discretionary
  allow_waiver   boolean NOT NULL DEFAULT true,
  is_active      boolean NOT NULL DEFAULT true,
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES platform.app_user(id),
  CONSTRAINT fee_kind_chk CHECK (fee_kind IN ('flat','per_unit','bond')),
  CONSTRAINT fee_gst_chk  CHECK (gst_treatment IN ('gst','gst_free','input_taxed'))
);
CREATE INDEX IF NOT EXISTS idx_fee_module ON property.fee (module_code) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_fee_category ON property.fee (category_id);

-- --- Per-financial-year amounts (the adopted schedule) -----------------------
CREATE TABLE IF NOT EXISTS property.fee_schedule (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fee_id             uuid NOT NULL REFERENCES property.fee(id) ON DELETE CASCADE,
  financial_year_id  uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  amount             numeric NOT NULL DEFAULT 0,      -- flat amount / unit amount / bond amount
  adopted_date       date,
  notes              text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fee_id, financial_year_id)
);
CREATE INDEX IF NOT EXISTS idx_fee_schedule_fy ON property.fee_schedule (financial_year_id);

-- --- A fee applied to a payer / source record (payments attach here) ---------
CREATE TABLE IF NOT EXISTS property.fee_charge (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_number      text UNIQUE NOT NULL,
  fee_id             uuid NOT NULL REFERENCES property.fee(id),
  financial_year_id  uuid REFERENCES property.financial_year(id),
  customer_id        uuid REFERENCES property.customer(id) ON DELETE SET NULL,  -- payer
  module_code        text,                            -- what it's regarding (module)
  source_record_id   uuid,                            -- the record it's regarding
  regarding          text,                            -- free description e.g. 'Booking Reference No: 661'
  quantity           numeric NOT NULL DEFAULT 1,
  unit_amount        numeric,                         -- snapshot of the fee's amount at charge time
  amount             numeric NOT NULL DEFAULT 0,      -- net (ex-GST) charge = quantity * unit_amount - discount
  gst_amount         numeric NOT NULL DEFAULT 0,
  is_bond            boolean NOT NULL DEFAULT false,
  waived             boolean NOT NULL DEFAULT false,
  waiver_reason      text,
  discount_amount    numeric NOT NULL DEFAULT 0,
  amount_paid        numeric NOT NULL DEFAULT 0,
  balance            numeric,                          -- amount + gst - amount_paid (0 when paid/waived)
  status             text NOT NULL DEFAULT 'outstanding', -- outstanding | part_paid | paid | waived | refunded | cancelled
  charged_date       date NOT NULL DEFAULT current_date,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES platform.app_user(id),
  CONSTRAINT fee_charge_status_chk CHECK (status IN ('outstanding','part_paid','paid','waived','refunded','cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_fee_charge_fee ON property.fee_charge (fee_id);
CREATE INDEX IF NOT EXISTS idx_fee_charge_customer ON property.fee_charge (customer_id);
CREATE INDEX IF NOT EXISTS idx_fee_charge_source ON property.fee_charge (module_code, source_record_id);
CREATE INDEX IF NOT EXISTS idx_fee_charge_status ON property.fee_charge (status);

-- timestamp triggers
DROP TRIGGER IF EXISTS trg_fee_category_ts ON property.fee_category;
CREATE TRIGGER trg_fee_category_ts BEFORE INSERT OR UPDATE ON property.fee_category FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_fee_ts ON property.fee;
CREATE TRIGGER trg_fee_ts BEFORE INSERT OR UPDATE ON property.fee FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_fee_schedule_ts ON property.fee_schedule;
CREATE TRIGGER trg_fee_schedule_ts BEFORE INSERT OR UPDATE ON property.fee_schedule FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_fee_charge_ts ON property.fee_charge;
CREATE TRIGGER trg_fee_charge_ts BEFORE INSERT OR UPDATE ON property.fee_charge FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
