-- =============================================================================
-- 0113_venue_hire.sql — Venue Hire / Bookings module. Metadata-driven, per-council
-- configurable bookable venues/resources (each with its own hire rates, bond and
-- custom intake fields), an availability model that prevents double-booking, a
-- request → approve/decline → confirm → complete workflow, and money that ties to
-- the GL: the hire fee raises an AR invoice (Dr 1210 / Cr revenue / Cr GST) and
-- the refundable bond is held as a liability in 2500 (Dr 1100 / Cr 2500) and
-- reversed on refund. All idempotent.
-- =============================================================================

-- Bookable venues / resources (the catalogue councils configure).
CREATE TABLE IF NOT EXISTS property.venue (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code              text UNIQUE NOT NULL,
  name              text NOT NULL,
  description       text,
  location_text     text,
  capacity          int,
  hourly_rate       numeric(12,2) NOT NULL DEFAULT 0,
  daily_rate        numeric(12,2) NOT NULL DEFAULT 0,
  session_rate      numeric(12,2) NOT NULL DEFAULT 0,          -- flat per-booking option
  bond_amount       numeric(12,2) NOT NULL DEFAULT 0,          -- default refundable bond
  fee_taxable       boolean NOT NULL DEFAULT true,             -- hire fee GST treatment
  revenue_account   text NOT NULL DEFAULT '4400',              -- GL income code for the hire fee
  requires_approval boolean NOT NULL DEFAULT true,
  min_hours         numeric(6,2) NOT NULL DEFAULT 1,
  is_active         boolean NOT NULL DEFAULT true,
  sort_order        int NOT NULL DEFAULT 100,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- Per-venue configurable custom fields (mirrors the Service Requests pattern).
CREATE TABLE IF NOT EXISTS property.venue_field (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id    uuid NOT NULL REFERENCES property.venue(id) ON DELETE CASCADE,
  seq         int  NOT NULL DEFAULT 1,
  field_key   text NOT NULL,
  label       text NOT NULL,
  field_type  text NOT NULL DEFAULT 'text',
  options     text,
  is_required boolean NOT NULL DEFAULT false,
  help_text   text,
  show_public boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, field_key)
);

CREATE TABLE IF NOT EXISTS property.venue_booking (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_number text UNIQUE,
  venue_id       uuid REFERENCES property.venue(id),
  customer_id    uuid REFERENCES property.customer(id),
  property_id    uuid REFERENCES property.property(id),
  status         text NOT NULL DEFAULT 'requested',            -- requested|approved|declined|confirmed|cancelled|completed
  event_name     text,
  purpose        text,
  start_at       timestamptz NOT NULL,
  end_at         timestamptz NOT NULL,
  attendees      int,
  rate_basis     text NOT NULL DEFAULT 'hourly',              -- hourly|daily|session
  hire_fee       numeric(12,2) NOT NULL DEFAULT 0,
  fee_taxable    boolean NOT NULL DEFAULT true,
  bond_amount    numeric(12,2) NOT NULL DEFAULT 0,
  bond_status    text NOT NULL DEFAULT 'none',                -- none|held|refunded|forfeited
  bond_journal_id  uuid,
  refund_journal_id uuid,
  fee_invoice_id uuid,
  intake_data    jsonb NOT NULL DEFAULT '{}'::jsonb,
  conditions     text,
  decision_notes text,
  approved_by    uuid,
  approved_at    timestamptz,
  contact_name   text,
  contact_phone  text,
  cancel_reason  text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT venue_booking_time_ck CHECK (end_at > start_at)
);
CREATE INDEX IF NOT EXISTS idx_venue_booking_venue ON property.venue_booking (venue_id, start_at);
CREATE INDEX IF NOT EXISTS idx_venue_booking_status ON property.venue_booking (status);
CREATE INDEX IF NOT EXISTS idx_venue_booking_customer ON property.venue_booking (customer_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_venue_ts') THEN
    CREATE TRIGGER trg_venue_ts         BEFORE INSERT OR UPDATE ON property.venue          FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_venue_booking_ts BEFORE INSERT OR UPDATE ON property.venue_booking  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('VENUE_BOOKING_NUMBER', 'Venue booking number', 'VH', 1, 4)
ON CONFLICT (code) DO NOTHING;

-- --- Permissions -------------------------------------------------------------
UPDATE platform.app_role SET permissions = array_append(permissions, 'venue.*')
  WHERE code IN ('records_officer','rates_officer') AND NOT ('venue.*' = ANY(permissions));
UPDATE platform.app_role SET permissions = array_append(permissions, 'venue.view')
  WHERE code IN ('finance_officer','read_only')
    AND NOT ('venue.view' = ANY(permissions)) AND NOT ('*' = ANY(permissions));
