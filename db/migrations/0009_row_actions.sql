-- =============================================================================
-- 0009_row_actions.sql
-- Add "Subdivide" to the Property cog menu (consolidation is a multi-select
-- toolbar action, so it isn't a per-row cog item).
-- =============================================================================
UPDATE meta.grid_view
   SET row_actions = '[
      {"code":"view",        "label":"View",                 "icon":"eye"},
      {"code":"edit",        "label":"Edit Property",        "icon":"pencil",   "permission":"property.property.edit"},
      {"code":"subdivide",   "label":"Subdivide",            "icon":"scissors", "permission":"property.transfer.edit"},
      {"code":"parcels",     "label":"Parcels & Titles",     "icon":"map"},
      {"code":"attributes",  "label":"Attributes / Messages","icon":"flag"},
      {"code":"improvements","label":"Improvements",         "icon":"home"},
      {"code":"attach",      "label":"Attach Document",      "icon":"paperclip","permission":"property.attachment.add"},
      {"code":"ownership",   "label":"Change of Ownership",  "icon":"users",    "permission":"property.transfer.edit"},
      {"code":"audit",       "label":"Audit History",        "icon":"history"}
   ]'::jsonb
 WHERE code = 'ALL_PROPERTIES';
