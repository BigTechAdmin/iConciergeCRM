-- =============================================================================
-- 0116_venue_hierarchy_fees.sql — bring Venue Hire up to the depth councils need
-- (iConcierge-style "Venues & Fields"):
--   • master venues that contain sub-venues / fields (self-referencing hierarchy);
--   • operating hours per venue (so we can flag "incomplete hours");
--   • a fully CONFIGURABLE per-financial-year fee framework — sections (Hire,
--     Sportsfields & Parks, Special Events, Other) each holding components that
--     may be a flat amount, a bond, or a percentage, and may be split by
--     business / after hours. Values are held per venue per FY; a sub-venue
--     inherits its master's value unless it sets its own.
-- Idempotent.
-- =============================================================================

-- --- Hierarchy + hours -------------------------------------------------------
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS parent_id    uuid REFERENCES property.venue(id) ON DELETE SET NULL;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS is_bookable  boolean NOT NULL DEFAULT true;   -- masters can be non-bookable containers
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS facility_type text;                            -- e.g. 'Hall', 'Sportsground', 'Field', 'Park'
CREATE INDEX IF NOT EXISTS idx_venue_parent ON property.venue (parent_id);

CREATE TABLE IF NOT EXISTS property.venue_hours (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id    uuid NOT NULL REFERENCES property.venue(id) ON DELETE CASCADE,
  day_of_week int  NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),   -- 0=Mon … 6=Sun
  open_time   time,
  close_time  time,
  is_closed   boolean NOT NULL DEFAULT false,
  UNIQUE (venue_id, day_of_week)
);

-- --- Configurable fee framework ---------------------------------------------
CREATE TABLE IF NOT EXISTS property.venue_fee_section (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code       text UNIQUE NOT NULL,
  name       text NOT NULL,
  sort_order int  NOT NULL DEFAULT 100,
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.venue_fee_component (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id  uuid NOT NULL REFERENCES property.venue_fee_section(id) ON DELETE CASCADE,
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  group_label text,                                             -- optional sub-heading within a section
  value_type  text NOT NULL DEFAULT 'amount' CHECK (value_type IN ('amount','bond','percentage')),
  split_hours boolean NOT NULL DEFAULT false,                   -- true = business-hours + after-hours values
  gst_inc     boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 100,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_venue_fee_component_section ON property.venue_fee_component (section_id);

CREATE TABLE IF NOT EXISTS property.venue_fee_value (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id           uuid NOT NULL REFERENCES property.venue(id) ON DELETE CASCADE,
  financial_year_id  uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  component_id       uuid NOT NULL REFERENCES property.venue_fee_component(id) ON DELETE CASCADE,
  amount             numeric(12,2),                             -- the value, or business-hours value / percentage
  amount_after       numeric(12,2),                             -- after-hours value when the component is split
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, financial_year_id, component_id)
);
CREATE INDEX IF NOT EXISTS idx_venue_fee_value_lookup ON property.venue_fee_value (venue_id, financial_year_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_venue_fee_section_ts') THEN
    CREATE TRIGGER trg_venue_fee_section_ts   BEFORE INSERT OR UPDATE ON property.venue_fee_section   FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_venue_fee_component_ts BEFORE INSERT OR UPDATE ON property.venue_fee_component FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_venue_fee_value_ts     BEFORE INSERT OR UPDATE ON property.venue_fee_value     FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
END $$;
