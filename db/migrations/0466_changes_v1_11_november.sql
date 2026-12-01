-- =============================================================================
-- 0466: Gloria's "Changes for Claude, Version 1" (11 November 2026).
--
-- 1. A waste collection type can take unlimited bookings at no extra cost
--    ("For certain Collection Types, there should be an option to allow
--    infinite bookings at no extra cost"). Such a booking is never charged,
--    uses none of the type's free collections and none of the property's
--    yearly allowance. Off for every existing type.
-- =============================================================================

ALTER TABLE property.waste_booking_type ADD COLUMN IF NOT EXISTS unlimited_free boolean NOT NULL DEFAULT false;

-- 2. "Concierge" (booking time with an officer) is now called "Appointments",
--    so it is not confused with "Ask the Concierge", the automated assistant.
--    A menu entry the council left with the old shipped name follows; one the
--    council renamed to anything else keeps its own words.
UPDATE meta.nav_item SET label = 'Appointments' WHERE label = 'Concierge';

-- 3. Favourite menu items, per staff member, kept on the server so they follow
--    the officer to any browser or computer ("An option to favourite menu items
--    per user and carry the changes regardless of which browser the user logs
--    into"). A row is a menu item's key and the label it had when starred.
CREATE TABLE IF NOT EXISTS platform.user_menu_favourite (
  user_id    uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  item_key   text NOT NULL CHECK (length(item_key) BETWEEN 1 AND 120),
  label      text NOT NULL CHECK (length(label) BETWEEN 1 AND 160),
  sort_order int  NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item_key)
);

-- 4. The council's own menu layout ("is it possible for the administrator to
--    manage, name and reorder menus and groupings"). One row: for each menu
--    heading or sub heading, the name the council gives it, its place in the
--    order, and whether it is hidden. Empty means the menu as shipped.
CREATE TABLE IF NOT EXISTS platform.menu_layout (
  id         int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  layout     jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
