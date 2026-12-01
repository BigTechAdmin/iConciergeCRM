-- A managed Venue Type lookup (the "Venue type" the hirer picks when searching),
-- plus a "Show all" option in each of the three search lookups meaning "don't
-- filter on this". Facility Types that are really venue types (Hall, Meeting Room)
-- are retired from the facility list. Idempotent.

CREATE TABLE IF NOT EXISTS property.venue_type (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text UNIQUE NOT NULL,
  sort_order int NOT NULL DEFAULT 100,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO property.venue_type (name, sort_order) VALUES
  ('Show all', 0), ('Hall', 10), ('Meeting Room', 20), ('Community Centre', 30), ('Theatre', 40),
  ('Reserve', 50), ('Sportsground', 60), ('Oval', 70), ('Field', 80), ('Room', 90),
  ('Pavilion', 100), ('Park', 110), ('Grandstand', 120), ('Amenities Building', 130), ('Kiosk', 140)
ON CONFLICT (name) DO UPDATE SET is_active=true, sort_order=EXCLUDED.sort_order;

-- "Show all" at the top of the event + facility lists too (means: no filter).
INSERT INTO property.venue_event_type (name, sort_order) VALUES ('Show all', 0)
ON CONFLICT (name) DO UPDATE SET is_active=true, sort_order=0;
INSERT INTO property.venue_facility_type (name, sort_order) VALUES ('Show all', 0)
ON CONFLICT (name) DO UPDATE SET is_active=true, sort_order=0;

-- Hall / Meeting Room are venue types, not facilities — retire them from the facility list.
UPDATE property.venue_facility_type SET is_active=false WHERE name IN ('Hall', 'Meeting Room');
