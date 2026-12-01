-- =============================================================================
-- 0112_waste_bookings.sql — Waste Bookings module. Metadata-driven, per-council
-- configurable booking types with custom intake fields, per-address annual
-- entitlements (e.g. free bulky collections), capacity-limited collection slots,
-- an A–Z "which bin?" disposal guide, and the iWasteless reuse noticeboard
-- (opt-in: a resident advertises an item they're throwing out — photo, address,
-- description, proposed collection date — so neighbours can claim it before it
-- goes to landfill). Over-entitlement fees post to AR/GL like the rest of the
-- system. All idempotent.
-- =============================================================================

-- Configurable booking types (the catalogue councils tailor to their processes).
CREATE TABLE IF NOT EXISTS property.waste_booking_type (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  text UNIQUE NOT NULL,
  name                  text NOT NULL,
  description           text,
  synonyms              text,                                  -- comma-separated, feeds AI intake
  free_per_year         int  NOT NULL DEFAULT 0,               -- annual per-property entitlement (0 = always chargeable if a fee is set)
  over_limit_fee        numeric(12,2) NOT NULL DEFAULT 0,      -- charged once the entitlement is used up
  over_limit_fee_taxable boolean NOT NULL DEFAULT false,       -- most statutory waste charges are GST-free
  lead_days             int  NOT NULL DEFAULT 3,               -- minimum days before the earliest collection
  max_items             int,                                   -- optional cap per booking
  iwasteless_enabled    boolean NOT NULL DEFAULT true,         -- offer the reuse noticeboard for this type
  is_active             boolean NOT NULL DEFAULT true,
  sort_order            int NOT NULL DEFAULT 100,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- Per-type configurable custom fields (mirrors the Service Requests pattern).
CREATE TABLE IF NOT EXISTS property.waste_booking_type_field (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type_id     uuid NOT NULL REFERENCES property.waste_booking_type(id) ON DELETE CASCADE,
  seq         int  NOT NULL DEFAULT 1,
  field_key   text NOT NULL,
  label       text NOT NULL,
  field_type  text NOT NULL DEFAULT 'text',                   -- text|textarea|number|date|select|phone|checkbox
  options     text,                                           -- comma-separated choices for 'select'
  is_required boolean NOT NULL DEFAULT false,
  help_text   text,
  show_public boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (type_id, field_key)
);

-- Capacity-limited collection slots (live "book me into a real day" scheduling).
CREATE TABLE IF NOT EXISTS property.waste_collection_slot (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_date   date NOT NULL,
  zone        text,                                           -- optional collection area / run
  type_id     uuid REFERENCES property.waste_booking_type(id) ON DELETE CASCADE,  -- null = any type
  capacity    int  NOT NULL DEFAULT 20,
  notes       text,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_waste_slot_date ON property.waste_collection_slot (slot_date);

-- The booking itself.
CREATE TABLE IF NOT EXISTS property.waste_booking (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_number text UNIQUE,
  type_id        uuid REFERENCES property.waste_booking_type(id),
  customer_id    uuid REFERENCES property.customer(id),
  property_id    uuid REFERENCES property.property(id),
  status         text NOT NULL DEFAULT 'requested',           -- draft|requested|scheduled|collected|cancelled
  slot_id        uuid REFERENCES property.waste_collection_slot(id) ON DELETE SET NULL,
  collection_date date,
  zone           text,
  location_text  text,
  description    text,
  item_count     int NOT NULL DEFAULT 0,
  intake_data    jsonb NOT NULL DEFAULT '{}'::jsonb,
  chargeable     boolean NOT NULL DEFAULT false,
  fee_amount     numeric(12,2) NOT NULL DEFAULT 0,
  entitlement_used boolean NOT NULL DEFAULT false,            -- consumed a free annual collection
  ar_invoice_id  uuid,                                        -- set when an over-entitlement fee is billed
  iwasteless     boolean NOT NULL DEFAULT false,              -- opted into the reuse noticeboard
  contact_name   text,
  contact_phone  text,
  cancel_reason  text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_waste_booking_status ON property.waste_booking (status);
CREATE INDEX IF NOT EXISTS idx_waste_booking_property ON property.waste_booking (property_id);
CREATE INDEX IF NOT EXISTS idx_waste_booking_customer ON property.waste_booking (customer_id);

-- Individual items on a booking (drives the noticeboard listing + item cap).
CREATE TABLE IF NOT EXISTS property.waste_booking_item (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id  uuid NOT NULL REFERENCES property.waste_booking(id) ON DELETE CASCADE,
  seq         int NOT NULL DEFAULT 1,
  description text NOT NULL,
  quantity    int NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_waste_item_booking ON property.waste_booking_item (booking_id);

-- Photos / attachments (bytes stored in-DB, mirrors sr_attachment).
CREATE TABLE IF NOT EXISTS property.waste_attachment (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id    uuid NOT NULL REFERENCES property.waste_booking(id) ON DELETE CASCADE,
  filename      text NOT NULL,
  content_type  text NOT NULL DEFAULT 'application/octet-stream',
  byte_size     int  NOT NULL DEFAULT 0,
  data          bytea NOT NULL,
  is_public     boolean NOT NULL DEFAULT false,               -- true = shown on the noticeboard
  uploaded_by   uuid,
  uploaded_name text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_waste_attachment_booking ON property.waste_attachment (booking_id);

-- iWasteless reuse noticeboard — one listing per opted-in booking.
CREATE TABLE IF NOT EXISTS property.waste_noticeboard (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id              uuid NOT NULL REFERENCES property.waste_booking(id) ON DELETE CASCADE,
  property_id             uuid REFERENCES property.property(id),
  display_location        text,                               -- public kerbside address (deliberately shown)
  description             text,
  proposed_collection_date date,
  photo_attachment_id     uuid REFERENCES property.waste_attachment(id) ON DELETE SET NULL,
  status                  text NOT NULL DEFAULT 'active',      -- active|claimed|collected|withdrawn|expired
  claim_note              text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (booking_id)
);
CREATE INDEX IF NOT EXISTS idx_waste_notice_status ON property.waste_noticeboard (status);

-- A–Z "which bin?" disposal guide (reduce landfill / avoid needless bookings).
CREATE TABLE IF NOT EXISTS property.waste_disposal_guide (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_name      text NOT NULL,
  synonyms       text,
  method         text NOT NULL,                               -- e.g. 'Red bin', 'Yellow recycling', 'Book bulky collection', 'Drop-off'
  instructions   text,
  is_bookable    boolean NOT NULL DEFAULT false,              -- points the resident at a booking type
  booking_type_id uuid REFERENCES property.waste_booking_type(id) ON DELETE SET NULL,
  sort_order     int NOT NULL DEFAULT 100,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_waste_guide_item ON property.waste_disposal_guide (lower(item_name));

-- Keep updated_at fresh via the shared trigger.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_waste_type_ts') THEN
    CREATE TRIGGER trg_waste_type_ts     BEFORE INSERT OR UPDATE ON property.waste_booking_type       FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_waste_slot_ts     BEFORE INSERT OR UPDATE ON property.waste_collection_slot     FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_waste_booking_ts  BEFORE INSERT OR UPDATE ON property.waste_booking             FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_waste_notice_ts   BEFORE INSERT OR UPDATE ON property.waste_noticeboard         FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_waste_guide_ts    BEFORE INSERT OR UPDATE ON property.waste_disposal_guide      FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
END $$;

-- Reference number generator.
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('WASTE_BOOKING_NUMBER', 'Waste booking number', 'WB', 1, 4)
ON CONFLICT (code) DO NOTHING;

-- --- Permissions -------------------------------------------------------------
UPDATE platform.app_role SET permissions = array_append(permissions, 'waste.*')
  WHERE code IN ('records_officer','rates_officer') AND NOT ('waste.*' = ANY(permissions));
UPDATE platform.app_role SET permissions = array_append(permissions, 'waste.view')
  WHERE code IN ('finance_officer','read_only')
    AND NOT ('waste.view' = ANY(permissions)) AND NOT ('*' = ANY(permissions));
