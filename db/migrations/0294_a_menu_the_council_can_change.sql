-- ============================================================================
-- A MENU THE COUNCIL CAN CHANGE.
--
-- meta.nav_item has existed since 0129, and the header that migration was
-- shipped with says what it was for:
--
--     "The runtimes (staff web sidebar; the resident app menu later) render
--      the active items."
--
-- The "later" never happened. The resident app's menu is a fixed `MENU` array
-- in apps/mobile/src/components/AppHeader.tsx and a fixed set of tiles in
-- HomeScreen.tsx: the labels, the sub-lines, the order and the three section
-- headings are compiled into the bundle. A council that wants "Concierge"
-- called "Book an appointment", or wants its own published form on the home
-- screen rather than two taps inside Council Forms, needs a new build of the
-- resident app. On the web PWA that is a re-export and a repackage; in an App
-- Store build it is a resubmission and a review. Neither is a thing a council
-- should have to buy in order to rename a menu entry.
--
-- So this table starts serving the resident app too, and it needs three things
-- it does not have.
--
-- ---- 1. AN AUDIENCE, DEFAULTING TO THE WAY THINGS ARE ----------------------
--
-- Every row in this table today was created by somebody placing a form or a
-- list in the STAFF sidebar, and the seeded demonstration rows are two of them.
-- A column that defaulted to 'both' would push a council's internal "Recent
-- Service Requests" list into every resident's menu on the morning after an
-- upgrade. So the default is 'staff' and the backfill is nothing at all: the
-- staff menu is byte for byte what it was, and a resident sees an item only
-- because somebody chose to put it there. Same direction as 0283's
-- resident_facing, and for the same reason.
--
-- ---- 2. A FOURTH KIND OF TARGET: A PART OF THE APP ITSELF ------------------
--
-- 'screen', 'query' and 'url' can all ADD something to a menu, and none of them
-- can change what is already there. Renaming or reordering a built-in module is
-- the commonest menu change a council asks for and it was the one thing this
-- table could not express.
--
-- 'module' closes that, with target_key holding a resident module key from
-- apps/api/src/config/modules.catalogue.ts ('rates', 'appointments', …). The
-- resident app matches it against its own built-in entry for that key and uses
-- the council's label, sub-line, section and order in place of the compiled
-- ones. The DESTINATION still comes from the app's own registry and is never
-- sent over the wire, which is deliberate: RootNavigator.tsx explains at length
-- why a route name that arrived from outside is checked against an allow-list
-- rather than trusted, and a menu is outside.
--
-- A module key this table names and the app does not know is skipped by the
-- app, so a council on an older build is never shown an entry that goes
-- nowhere.
--
-- ---- 3. A RESIDENT MENU MAY NOT NAME A LIST, AND THE DATABASE SAYS SO ------
--
-- target_type='query' points at a published low-code list. A list is a SELECT
-- over an allow-listed BUSINESS source — service requests, customers, tendered
-- prices — and the runtime that runs one requires `lowcode.run` plus the data
-- permission for that source (LowcodeQueryService.assertMaySee,
-- dataPermissionForSource). Nothing in that engine scopes a row to one person.
-- There is no resident-scoped source and there is no filter that could be
-- trusted to add one, so a resident-facing list is a list of OTHER RESIDENTS'
-- records, which is the one thing this product's privacy model exists to
-- prevent: every portal read is scoped to the signed-in resident's customer_id.
--
-- The resident nav endpoint drops a query item, and the designer refuses to
-- save one. Both of those are code, and code is edited. This is the check that
-- is not:
--
--     audience = 'staff' OR target_type <> 'query'
--
-- A future route that forgets the rule cannot write the row. If a resident-
-- facing list is ever wanted it will need resident-scoped SOURCES in the query
-- engine, and the day somebody builds those they will have to come here and
-- change this constraint, which is the right amount of friction for it.
-- ============================================================================

-- ---- The audience -----------------------------------------------------------
ALTER TABLE meta.nav_item
  ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'staff';

-- Added separately from the column so an upgrade that already has the column
-- (there is none, but migrations get re-run against trees in odd states) still
-- lands the constraint.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'nav_item_audience_check'
  ) THEN
    ALTER TABLE meta.nav_item
      ADD CONSTRAINT nav_item_audience_check
      CHECK (audience IN ('staff', 'resident', 'both'));
  END IF;
END $$;

COMMENT ON COLUMN meta.nav_item.audience IS
  'Which menu this item appears in: staff (the default, and what every pre-existing row is), resident, or both.';

-- ---- A fourth kind of target ------------------------------------------------
-- The original CHECK is named by Postgres after the column, so it is dropped by
-- that name and replaced rather than added beside — two overlapping CHECKs on
-- one column is how a table ends up rejecting a value both of them allow.
DO $$
DECLARE v_name text;
BEGIN
  SELECT conname INTO v_name
    FROM pg_constraint
   WHERE conrelid = 'meta.nav_item'::regclass
     AND contype = 'c'
     AND pg_get_constraintdef(oid) ILIKE '%target_type%'
     AND pg_get_constraintdef(oid) NOT ILIKE '%audience%'
   LIMIT 1;
  IF v_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE meta.nav_item DROP CONSTRAINT %I', v_name);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'nav_item_target_type_check'
  ) THEN
    ALTER TABLE meta.nav_item
      ADD CONSTRAINT nav_item_target_type_check
      CHECK (target_type IN ('screen', 'query', 'url', 'module'));
  END IF;
END $$;

COMMENT ON COLUMN meta.nav_item.target_type IS
  'What the item opens: screen (a published low-code form), query (a published low-code list, staff only), url, or module (a built-in part of the resident app, named by its resident module key).';

-- ---- A resident menu may not name a list -----------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'nav_item_resident_not_a_list'
  ) THEN
    ALTER TABLE meta.nav_item
      ADD CONSTRAINT nav_item_resident_not_a_list
      CHECK (audience = 'staff' OR target_type <> 'query');
  END IF;
END $$;

-- ---- What a resident entry needs that a staff one does not -----------------
--
-- show_on_home: the resident app has a home screen of tiles AND a drawer menu;
-- the staff app has one sidebar. An item is in the menu by virtue of being in
-- this table, and on the home screen only if somebody said so — the same
-- direction as the module placement map, which also defaults a NEW thing to
-- the quieter place rather than to the front page.
--
-- Deliberately NOT a second "show in menu" flag. A resident item that is in
-- neither place cannot be reached at all, which looks exactly like a council's
-- change not working; is_active already expresses "not shown", and it says so.
ALTER TABLE meta.nav_item
  ADD COLUMN IF NOT EXISTS show_on_home boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN meta.nav_item.show_on_home IS
  'Resident items: also offer this as a tile on the home screen. The drawer menu always carries it. Ignored for staff items, which have one sidebar.';

-- sub_label: every resident home tile has a line under its label saying what it
-- is for ("Lodge and track requests"). A council placing its own form on the
-- home screen beside them, or renaming a built-in one, needs to be able to
-- write that line too, or their entry is the one tile on the screen with
-- nothing under it.
ALTER TABLE meta.nav_item
  ADD COLUMN IF NOT EXISTS sub_label text;

COMMENT ON COLUMN meta.nav_item.sub_label IS
  'The line under the label on a resident home tile. Null means the app uses its own wording for a built-in module, and nothing for a council-added entry.';

-- ---- Reading it ------------------------------------------------------------
-- The resident runtime reads active items for its own audience, ordered. The
-- staff runtime's index (idx_nav_item_active, from 0129) does not carry the
-- audience, so it would scan every row and discard most of them on a council
-- that has built out a resident menu.
CREATE INDEX IF NOT EXISTS idx_nav_item_audience
  ON meta.nav_item (audience, is_active, sort_order);
