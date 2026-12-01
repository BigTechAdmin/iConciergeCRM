-- =============================================================================
-- 0171 — Driving Range, phase 2 (the rest of the Hudson Park spec).
--   • Coaches, coach availability and lessons.
--   • Programs (Kids Club etc.), program sessions and enrolments.
--   • Household members (dependants) for junior participation.
--   • Gift vouchers and promotions/concessions.
--   • Closures (range/bay) and waiting lists.
--   • Devices (dispensers / kiosks / terminals).
--   • Notification templates + an outbound notification log.
--   • Range orders + payments (the money trail for the counter).
-- Idempotent.
-- =============================================================================

-- ---- Household members (dependants) ----------------------------------------
CREATE TABLE IF NOT EXISTS property.range_household_member (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  full_name     text NOT NULL,
  date_of_birth date,
  emergency_contact text,
  medical_notes text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_range_household_customer ON property.range_household_member(customer_id);

-- ---- Coaches ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.range_coach (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name      text NOT NULL,
  email          text,
  phone          text,
  bio            text,
  permit_number  text,
  permit_expiry  date,
  credentials    text,
  fee_arrangement text,                 -- e.g. 'Council 20% of lesson fee'
  status         text NOT NULL DEFAULT 'active',   -- active | suspended | retired
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_coach_status_chk CHECK (status IN ('active','suspended','retired'))
);
CREATE TABLE IF NOT EXISTS property.range_coach_availability (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coach_id   uuid NOT NULL REFERENCES property.range_coach(id) ON DELETE CASCADE,
  weekday    integer NOT NULL,          -- 0=Sun..6=Sat
  start_min  integer NOT NULL,
  end_min    integer NOT NULL,
  bay_id     uuid REFERENCES property.range_bay(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS property.range_lesson (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference     text UNIQUE,
  coach_id      uuid REFERENCES property.range_coach(id) ON DELETE SET NULL,
  customer_id   uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  bay_id        uuid REFERENCES property.range_bay(id) ON DELETE SET NULL,
  lesson_type   text NOT NULL DEFAULT 'individual',   -- individual | group | clinic
  lesson_date   date NOT NULL,
  start_min     integer NOT NULL,
  duration_min  integer NOT NULL DEFAULT 60,
  price         numeric NOT NULL DEFAULT 0,
  status        text NOT NULL DEFAULT 'booked',        -- booked | completed | cancelled | no_show
  attendance    text,                                  -- attended | absent | null
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_lesson_status_chk CHECK (status IN ('booked','completed','cancelled','no_show'))
);
CREATE INDEX IF NOT EXISTS idx_range_lesson_coach ON property.range_lesson(coach_id, lesson_date);

-- ---- Programs + enrolments --------------------------------------------------
CREATE TABLE IF NOT EXISTS property.range_program (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  program_type text NOT NULL DEFAULT 'kids_club',      -- kids_club | clinic | camp | league
  age_min      integer,
  age_max      integer,
  capacity     integer NOT NULL DEFAULT 12,
  price        numeric NOT NULL DEFAULT 0,
  inclusions   text,
  status       text NOT NULL DEFAULT 'open',            -- open | closed | archived
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_program_status_chk CHECK (status IN ('open','closed','archived'))
);
CREATE TABLE IF NOT EXISTS property.range_program_session (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  program_id   uuid NOT NULL REFERENCES property.range_program(id) ON DELETE CASCADE,
  session_date date NOT NULL,
  start_min    integer,
  end_min      integer,
  sort_order   integer NOT NULL DEFAULT 100
);
CREATE TABLE IF NOT EXISTS property.range_enrolment (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference     text UNIQUE,
  program_id    uuid NOT NULL REFERENCES property.range_program(id) ON DELETE CASCADE,
  customer_id   uuid REFERENCES property.customer(id) ON DELETE SET NULL,      -- billing/parent
  member_id     uuid REFERENCES property.range_household_member(id) ON DELETE SET NULL, -- participant if a dependant
  participant_name text,
  status        text NOT NULL DEFAULT 'enrolled',        -- enrolled | waitlisted | cancelled | completed
  waiver_version text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_enrol_status_chk CHECK (status IN ('enrolled','waitlisted','cancelled','completed'))
);
CREATE INDEX IF NOT EXISTS idx_range_enrol_program ON property.range_enrolment(program_id);

-- ---- Gift vouchers + promotions --------------------------------------------
CREATE TABLE IF NOT EXISTS property.range_voucher (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           citext UNIQUE NOT NULL,
  voucher_type   text NOT NULL DEFAULT 'dollar',         -- dollar | product
  value          numeric NOT NULL DEFAULT 0,             -- initial dollar value / product count
  remaining      numeric NOT NULL DEFAULT 0,
  product_id     uuid REFERENCES property.range_product(id) ON DELETE SET NULL,
  purchaser_id   uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  recipient_name text,
  expires_on     date,                                   -- ACL: 3 years min
  status         text NOT NULL DEFAULT 'active',          -- active | redeemed | expired | cancelled
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_voucher_status_chk CHECK (status IN ('active','redeemed','expired','cancelled'))
);
CREATE TABLE IF NOT EXISTS property.range_promotion (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          citext UNIQUE NOT NULL,
  name          text NOT NULL,
  discount_type text NOT NULL DEFAULT 'percent',         -- percent | amount
  discount_value numeric NOT NULL DEFAULT 0,
  starts_on     date,
  ends_on       date,
  max_uses      integer,
  uses          integer NOT NULL DEFAULT 0,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_promo_disc_chk CHECK (discount_type IN ('percent','amount'))
);

-- ---- Closures + waiting lists ----------------------------------------------
CREATE TABLE IF NOT EXISTS property.range_closure (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope           text NOT NULL DEFAULT 'range',          -- range | bay
  bay_id          uuid REFERENCES property.range_bay(id) ON DELETE CASCADE,
  starts_at       timestamptz NOT NULL,
  ends_at         timestamptz NOT NULL,
  reason          text NOT NULL,
  public_message  text,
  refund_treatment text NOT NULL DEFAULT 'full_refund',   -- full_refund | credit | none
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_closure_scope_chk CHECK (scope IN ('range','bay')),
  CONSTRAINT range_closure_refund_chk CHECK (refund_treatment IN ('full_refund','credit','none'))
);
CREATE TABLE IF NOT EXISTS property.range_waitlist (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid REFERENCES property.customer(id) ON DELETE CASCADE,
  wait_date    date NOT NULL,
  start_min    integer,
  status       text NOT NULL DEFAULT 'waiting',            -- waiting | offered | claimed | expired | cancelled
  offered_at   timestamptz,
  claim_by     timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_waitlist_status_chk CHECK (status IN ('waiting','offered','claimed','expired','cancelled'))
);

-- ---- Devices (dispensers / kiosks / terminals) -----------------------------
CREATE TABLE IF NOT EXISTS property.range_device (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier    text UNIQUE NOT NULL,
  device_type   text NOT NULL DEFAULT 'dispenser',         -- dispenser | kiosk | terminal
  bay_id        uuid REFERENCES property.range_bay(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'online',            -- online | offline | fault
  firmware      text,
  last_seen     timestamptz,
  health        text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_device_type_chk CHECK (device_type IN ('dispenser','kiosk','terminal')),
  CONSTRAINT range_device_status_chk CHECK (status IN ('online','offline','fault'))
);

-- ---- Notification templates + log ------------------------------------------
CREATE TABLE IF NOT EXISTS property.range_notification_template (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        citext UNIQUE NOT NULL,
  name        text NOT NULL,
  channel     text NOT NULL DEFAULT 'email',               -- email | sms | push
  subject     text,
  body        text,
  is_active   boolean NOT NULL DEFAULT true,
  CONSTRAINT range_ntpl_channel_chk CHECK (channel IN ('email','sms','push'))
);
CREATE TABLE IF NOT EXISTS property.range_notification (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_code text,
  channel       text NOT NULL DEFAULT 'email',
  recipient     text,
  customer_id   uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  related_kind  text,
  related_id    uuid,
  subject       text,
  body          text,
  status        text NOT NULL DEFAULT 'queued',            -- queued | sent | failed
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  CONSTRAINT range_notif_status_chk CHECK (status IN ('queued','sent','failed'))
);
CREATE INDEX IF NOT EXISTS idx_range_notif_created ON property.range_notification(created_at);

-- ---- Orders + payments (the counter money trail) ----------------------------
CREATE TABLE IF NOT EXISTS property.range_order (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference     text UNIQUE NOT NULL,
  customer_id   uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  booking_id    uuid REFERENCES property.range_booking(id) ON DELETE SET NULL,
  description   text,
  total         numeric NOT NULL DEFAULT 0,
  gst_amount    numeric NOT NULL DEFAULT 0,
  amount_paid   numeric NOT NULL DEFAULT 0,
  status        text NOT NULL DEFAULT 'unpaid',            -- unpaid | part_paid | paid | refunded | cancelled
  channel       text NOT NULL DEFAULT 'counter',
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_order_status_chk CHECK (status IN ('unpaid','part_paid','paid','refunded','cancelled'))
);
CREATE TABLE IF NOT EXISTS property.range_payment (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id      uuid NOT NULL REFERENCES property.range_order(id) ON DELETE CASCADE,
  amount        numeric NOT NULL,
  method        text NOT NULL DEFAULT 'card',              -- card | cash | eftpos | voucher | online
  gateway_ref   text,
  status        text NOT NULL DEFAULT 'captured',          -- captured | refunded | failed
  operator      uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT range_payment_status_chk CHECK (status IN ('captured','refunded','failed'))
);
CREATE INDEX IF NOT EXISTS idx_range_payment_order ON property.range_payment(order_id);

-- timestamp + audit triggers on the mutable parents
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['range_household_member','range_coach','range_lesson','range_program','range_enrolment',
                           'range_voucher','range_promotion','range_waitlist','range_device','range_order'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
