-- =============================================================================
-- 0118_venue_types_map.sql — configurable Facility Types and Event Types
-- (managed lookups used by the venue + booking forms and their search screens),
-- venue map coordinates, and an event-type on bookings. Idempotent.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.venue_facility_type (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text UNIQUE NOT NULL,
  sort_order int NOT NULL DEFAULT 100,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.venue_event_type (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text UNIQUE NOT NULL,
  sort_order int NOT NULL DEFAULT 100,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS latitude  numeric(9,6);
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS longitude numeric(9,6);
ALTER TABLE property.venue_booking ADD COLUMN IF NOT EXISTS event_type text;

INSERT INTO property.venue_facility_type (name, sort_order) VALUES
  ('Hall', 10), ('Community Centre', 20), ('Room', 30), ('Sportsground', 40), ('Field', 50),
  ('Court', 60), ('Park', 70), ('Pavilion', 80), ('Oval', 90)
ON CONFLICT (name) DO NOTHING;

INSERT INTO property.venue_event_type (name, sort_order) VALUES
  ('Private function', 10), ('Community event', 20), ('Wedding', 30), ('Meeting', 40),
  ('Training / workshop', 50), ('Sporting event', 60), ('Market / stall', 70), ('Concert / performance', 80)
ON CONFLICT (name) DO NOTHING;

-- Give the seeded demo venues coordinates so the map has pins out of the box (Armidale CBD area).
UPDATE property.venue SET latitude=-30.5126, longitude=151.6655 WHERE code='VEN_TOWNHALL' AND latitude IS NULL;
UPDATE property.venue SET latitude=-30.5140, longitude=151.6702 WHERE code='VEN_MEETING'  AND latitude IS NULL;
UPDATE property.venue SET latitude=-30.5069, longitude=151.6580 WHERE code='VEN_RIVERSIDE' AND latitude IS NULL;
UPDATE property.venue SET latitude=-30.5190, longitude=151.6600 WHERE code='VEN_MEMORIAL'  AND latitude IS NULL;
