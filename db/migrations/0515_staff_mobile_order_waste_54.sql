-- =============================================================================
-- 0515 (build 54, Changes for Claude version 17)
--
-- The staff mobile view's tiles in an order: the council's (Administration,
-- Modules) and each officer's own (dragged on their phone). Add-only.
-- =============================================================================
ALTER TABLE property.staff_mobile_module ADD COLUMN IF NOT EXISTS sort_order int;

CREATE TABLE IF NOT EXISTS property.staff_mobile_user_order (
  user_id     uuid PRIMARY KEY,
  tile_keys   text[] NOT NULL DEFAULT '{}',
  updated_at  timestamptz NOT NULL DEFAULT now()
);
