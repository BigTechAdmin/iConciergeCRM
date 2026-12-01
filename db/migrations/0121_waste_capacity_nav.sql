-- =============================================================================
-- 0121_waste_capacity_nav.sql
--   Configurable waste-collection capacity + collection-truck navigation.
--
--   1. waste_year_config — per calendar year, which weekdays are collection days
--      and the maximum pickups allowed on each ("Cleanup Bookings Annual
--      Parameters"). This drives the booking calendar and caps bookings per day.
--   2. waste_settings — single row; the depot the collection route starts/ends at.
--   3. waste_booking.oversized — flag surfaced on the day's run sheet.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.waste_year_config (
  year        int PRIMARY KEY,
  mon_on boolean NOT NULL DEFAULT true,  mon_max int NOT NULL DEFAULT 100,
  tue_on boolean NOT NULL DEFAULT true,  tue_max int NOT NULL DEFAULT 70,
  wed_on boolean NOT NULL DEFAULT false, wed_max int NOT NULL DEFAULT 0,
  thu_on boolean NOT NULL DEFAULT false, thu_max int NOT NULL DEFAULT 0,
  fri_on boolean NOT NULL DEFAULT false, fri_max int NOT NULL DEFAULT 0,
  sat_on boolean NOT NULL DEFAULT false, sat_max int NOT NULL DEFAULT 0,
  sun_on boolean NOT NULL DEFAULT false, sun_max int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- Seed the current and next calendar year with sensible defaults.
INSERT INTO property.waste_year_config (year) VALUES (EXTRACT(YEAR FROM now())::int) ON CONFLICT DO NOTHING;
INSERT INTO property.waste_year_config (year) VALUES (EXTRACT(YEAR FROM now())::int + 1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS property.waste_settings (
  id         int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  depot_name text NOT NULL DEFAULT 'Council Depot',
  depot_lat  numeric(9,6) NOT NULL DEFAULT -30.5150,   -- Armidale-ish default; a council sets its own
  depot_lng  numeric(9,6) NOT NULL DEFAULT 151.6650,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.waste_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE property.waste_booking ADD COLUMN IF NOT EXISTS oversized boolean NOT NULL DEFAULT false;
