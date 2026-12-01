-- =============================================================================
-- 0129_lowcode_nav.sql — Low-code platform: NAVIGATION designer.
--
--   Lets an administrator place published forms (screens) and lists (queries)
--   into the menus themselves. A nav item points at a screen key, a query key or
--   a URL, sits in a named section, and has an order + active flag. The runtimes
--   (staff web sidebar; the resident app menu later) render the active items.
-- =============================================================================

CREATE TABLE IF NOT EXISTS meta.nav_item (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  section     text NOT NULL DEFAULT 'Menu',
  label       text NOT NULL,
  icon        text,
  target_type text NOT NULL CHECK (target_type IN ('screen','query','url')),
  target_key  text,               -- a published screen or query key
  url         text,               -- for target_type='url'
  sort_order  int NOT NULL DEFAULT 100,
  is_active   boolean NOT NULL DEFAULT true,
  created_by  uuid,
  updated_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_nav_item_active ON meta.nav_item (is_active, sort_order);

-- Seed a couple of items pointing at the demo form + demo list.
INSERT INTO meta.nav_item (section, label, icon, target_type, target_key, sort_order)
SELECT 'Custom Menu', 'Report a Complaint', 'chatbox', 'screen', 'resident_complaint', 10
WHERE NOT EXISTS (SELECT 1 FROM meta.nav_item);
INSERT INTO meta.nav_item (section, label, icon, target_type, target_key, sort_order)
SELECT 'Custom Menu', 'Recent Service Requests', 'list', 'query', 'recent_service_requests', 20
WHERE (SELECT count(*) FROM meta.nav_item) = 1;
