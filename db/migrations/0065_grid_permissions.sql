-- =============================================================================
-- 0065_grid_permissions.sql  —  per-entity permission module for grid access.
--
-- The generic grid endpoint (/api/grid/:viewCode) renders any metadata-defined
-- view. Previously it was authenticated but not permission-gated, so any signed-in
-- user could read or export any view regardless of their module permissions.
--
-- We tag every entity with the permission "module" that governs it, so the grid
-- can require `<module>.view` for the view's entity. The default is 'property'
-- (a floor every role already holds); specific modules are set in seed after the
-- entities exist. Adding the column here (structure) keeps migrations idempotent;
-- the data mapping lives in db/seed/0028_grid_permissions.sql.
-- =============================================================================

ALTER TABLE meta.entity_definition
  ADD COLUMN IF NOT EXISTS permission_module text NOT NULL DEFAULT 'property';
