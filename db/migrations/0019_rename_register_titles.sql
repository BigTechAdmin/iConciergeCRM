-- =============================================================================
-- 0019_rename_register_titles.sql
-- Drop the word "All" from the Streets and Suburbs screen titles.
-- =============================================================================
UPDATE meta.grid_view SET name = 'Streets' WHERE code = 'STREETS' AND name = 'All Streets';
UPDATE meta.grid_view SET name = 'Suburbs' WHERE code = 'SUBURBS' AND name = 'All Suburbs';
