-- =============================================================================
-- 0170 — Driving Range booking & administration (Hudson Park spec).
-- A specialised bookable facility that sits alongside Venues but has its own
-- mechanics: individually-numbered bays, ball buckets sold as products, prepaid
-- ball-credit "value cards" backed by an IMMUTABLE ball ledger (the balance is
-- money already paid, so every movement is auditable), peak / off-peak time
-- bands, and a staff bay board with check-in / no-show / move.
-- This build covers the staff/admin Phase-1 "Must" core; coach portal, kids-club
-- programs, vouchers, kiosks/dispensers and the customer app are later phases.
-- Idempotent.
-- =============================================================================

-- ---- Bays -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.range_bay (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bay_number         integer UNIQUE NOT NULL,
  position_label     text,
  covered            boolean NOT NULL DEFAULT false,
  floodlit           boolean NOT NULL DEFAULT false,
  accessible         boolean NOT NULL DEFAULT false,
  coaching_bay       boolean NOT NULL DEFAULT false,
  left_handed        boolean NOT NULL DEFAULT false,
  target_orientation text,
  status             text NOT NULL DEFAULT 'in_service',   -- in_service | out_of_service | maintenance
  dispenser_id       text,
  sort_order         integer NOT NULL DEFAULT 100,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_bay_status_chk CHECK (status IN ('in_service','out_of_service','maintenance'))
);

-- ---- Products (buckets, value cards, hire, kids club) -----------------------
CREATE TABLE IF NOT EXISTS property.range_product (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          citext UNIQUE NOT NULL,
  name          text NOT NULL,
  product_type  text NOT NULL DEFAULT 'bucket',   -- bucket | value_card | hire | kids_club | package
  balls         integer NOT NULL DEFAULT 0,       -- balls dispensed (bucket) / credited (value_card)
  price         numeric NOT NULL DEFAULT 0,
  gst_treatment text NOT NULL DEFAULT 'gst_free', -- gst | gst_free
  description   text,
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    integer NOT NULL DEFAULT 100,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_product_type_chk CHECK (product_type IN ('bucket','value_card','hire','kids_club','package')),
  CONSTRAINT range_product_gst_chk  CHECK (gst_treatment IN ('gst','gst_free'))
);

-- ---- Ball-credit balance per customer + the IMMUTABLE ledger -----------------
CREATE TABLE IF NOT EXISTS property.range_ball_balance (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid UNIQUE NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  balance     integer NOT NULL DEFAULT 0,          -- balls currently held
  expires_on  date,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.range_ball_movement (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  quantity      integer NOT NULL,                  -- +credit / -debit (balls)
  reason        text NOT NULL,                     -- purchase | value_card | dispense | adjustment | expiry | reversal | transfer
  detail        text,
  channel       text,
  bay_id        uuid REFERENCES property.range_bay(id) ON DELETE SET NULL,
  booking_id    uuid,
  operator      uuid,
  balance_after integer NOT NULL,                  -- running balance snapshot
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_move_reason_chk CHECK (reason IN ('purchase','value_card','dispense','adjustment','expiry','reversal','transfer'))
);
CREATE INDEX IF NOT EXISTS idx_range_move_customer ON property.range_ball_movement(customer_id, created_at);
-- The ledger is append-only: block UPDATE/DELETE so a balance can never be
-- silently rewritten (the balance is prepaid money, so this must be auditable).
CREATE OR REPLACE FUNCTION property.range_ledger_immutable() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'range_ball_movement is append-only (ledger integrity)'; END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_range_ledger_immutable ON property.range_ball_movement;
CREATE TRIGGER trg_range_ledger_immutable BEFORE UPDATE OR DELETE ON property.range_ball_movement
  FOR EACH ROW EXECUTE FUNCTION property.range_ledger_immutable();

-- ---- Bay bookings -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.range_booking (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference      text UNIQUE NOT NULL,
  customer_id    uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  bay_id         uuid REFERENCES property.range_bay(id) ON DELETE SET NULL,
  booking_date   date NOT NULL,
  start_min      integer NOT NULL,
  end_min        integer NOT NULL,
  duration_min   integer NOT NULL,
  band           text NOT NULL DEFAULT 'off_peak',  -- peak | off_peak
  balls          integer NOT NULL DEFAULT 0,
  from_balance   boolean NOT NULL DEFAULT false,     -- drew balls from prepaid credit
  product_id     uuid REFERENCES property.range_product(id) ON DELETE SET NULL,
  price          numeric NOT NULL DEFAULT 0,
  gst_amount     numeric NOT NULL DEFAULT 0,
  status         text NOT NULL DEFAULT 'booked',     -- booked | checked_in | completed | no_show | cancelled
  channel        text NOT NULL DEFAULT 'counter',
  token          text,
  checked_in_at  timestamptz,
  checked_out_at timestamptz,
  assistance     boolean NOT NULL DEFAULT false,
  note           text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_booking_status_chk CHECK (status IN ('booked','checked_in','completed','no_show','cancelled')),
  CONSTRAINT range_booking_band_chk CHECK (band IN ('peak','off_peak')),
  CONSTRAINT range_booking_time_chk CHECK (end_min > start_min)
);
CREATE INDEX IF NOT EXISTS idx_range_booking_day ON property.range_booking(booking_date);
CREATE INDEX IF NOT EXISTS idx_range_booking_bay ON property.range_booking(bay_id, booking_date);

-- ---- Trading hours + peak bands per weekday --------------------------------
CREATE TABLE IF NOT EXISTS property.range_hours (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  weekday        integer UNIQUE NOT NULL,           -- 0=Sun .. 6=Sat
  closed         boolean NOT NULL DEFAULT false,
  open_min       integer,
  close_min      integer,                           -- may exceed 1440 (past midnight)
  peak_start_min integer,
  peak_end_min   integer,
  maint_start_min integer,
  maint_end_min   integer
);

-- ---- Single-row config ------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.range_config (
  id                     text PRIMARY KEY DEFAULT 'default',
  booking_window_days    integer NOT NULL DEFAULT 14,
  min_lead_min           integer NOT NULL DEFAULT 15,
  durations              integer[] NOT NULL DEFAULT '{30,60,90}',
  checkout_hold_min      integer NOT NULL DEFAULT 10,
  early_checkin_min      integer NOT NULL DEFAULT 15,
  no_show_grace_min      integer NOT NULL DEFAULT 15,
  max_concurrent         integer NOT NULL DEFAULT 3,
  max_bays_per_txn       integer NOT NULL DEFAULT 4,
  walkup_hold_pct        integer NOT NULL DEFAULT 30,
  last_sale_min          integer NOT NULL DEFAULT 1440,   -- midnight
  ref_prefix             text NOT NULL DEFAULT 'HP',
  peak_surcharge_pct     numeric NOT NULL DEFAULT 0,      -- charge for balls only by default
  value_card_expiry_months integer NOT NULL DEFAULT 24,
  updated_at             timestamptz NOT NULL DEFAULT now()
);

-- timestamp triggers on the mutable tables
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['range_bay','range_product','range_ball_balance','range_booking'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
