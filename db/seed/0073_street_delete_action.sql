-- =============================================================================
-- 0073 — Add a "Delete" action to the Streets register cog menu (runs after the
-- STREETS grid view is seeded in 0005), matching the iConciergeCRM staff
-- workflow: edit / delete a street from the action menu. Idempotent.
-- =============================================================================
UPDATE meta.grid_view
   SET row_actions = row_actions || '[{"code":"delete","label":"Delete Street","icon":"trash"}]'::jsonb
 WHERE code = 'STREETS'
   AND NOT (row_actions @> '[{"code":"delete"}]'::jsonb);
