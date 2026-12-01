-- Fee Category + itemised fee breakdown, matching the iConcierge booking flow.
-- A Fee Category is a named hire tier (e.g. "Casual Hire - Venue", "Commercial
-- Hire - Venue") carrying a per-hour venue-hire rate and a per-hour supervision
-- rate. The booking's itemised breakdown (Venue Hire Fee, Supervision Fee,
-- Application Fee, Public Liability Insurance Fee, Bond) is derived from the
-- chosen category plus the per-venue application/insurance/bond config.

CREATE TABLE IF NOT EXISTS property.venue_fee_category (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text UNIQUE,
  name          text NOT NULL,
  hourly_rate   numeric(12,2) NOT NULL DEFAULT 0,   -- GST-inclusive venue-hire rate per hour
  supervision_rate numeric(12,2) NOT NULL DEFAULT 0, -- GST-inclusive supervision rate per hour (0 = none)
  taxable       boolean NOT NULL DEFAULT true,       -- hire + supervision attract GST
  sort_order    int NOT NULL DEFAULT 100,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Which category was chosen, and the supervision charged.
ALTER TABLE property.venue_booking
  ADD COLUMN IF NOT EXISTS fee_category_id       uuid REFERENCES property.venue_fee_category(id),
  ADD COLUMN IF NOT EXISTS fee_category_name     text,
  ADD COLUMN IF NOT EXISTS supervision_fee_amount numeric(12,2);

-- Seed a sensible pair of categories so the flow shows the full itemised
-- breakdown out of the box (councils edit these in the venue admin).
INSERT INTO property.venue_fee_category (code, name, hourly_rate, supervision_rate, sort_order)
SELECT 'CASUAL_VENUE', 'Casual Hire - Venue', 50.40, 19.95, 10
WHERE NOT EXISTS (SELECT 1 FROM property.venue_fee_category WHERE code='CASUAL_VENUE');
INSERT INTO property.venue_fee_category (code, name, hourly_rate, supervision_rate, sort_order)
SELECT 'COMMERCIAL_VENUE', 'Commercial Hire - Venue', 84.00, 30.00, 20
WHERE NOT EXISTS (SELECT 1 FROM property.venue_fee_category WHERE code='COMMERCIAL_VENUE');
