-- =============================================================================
-- 0013_grid_trim_and_import.sql
--   * Remove Resident Parking Area / Bin Collection Day / Collection Zone from
--     the Property search grid (they remain editable/viewable fields).
--   * Seed field mappings for the generic title-particulars import.
-- (Existing-DB upgrade; fresh installs get the equivalent from the seed files.)
-- =============================================================================

DELETE FROM meta.grid_column gc
 USING meta.field_definition fd, meta.grid_view gv
 WHERE gc.field_id = fd.id AND gc.grid_view_id = gv.id AND gv.code = 'ALL_PROPERTIES'
   AND fd.code IN ('resident_parking_area','bin_collection_day','collection_zone');

UPDATE imports.source_format SET match_key_field='lot_id' WHERE code='GENERIC_TITLE_CSV';

-- Config-driven column mapping for the generic title CSV (source col -> target).
INSERT INTO imports.field_mapping (source_format_id, source_field, target_entity, target_field, target_is_custom)
SELECT sf.id, m.sf, m.te, m.tf, false
FROM imports.source_format sf
JOIN (VALUES
  ('lot_id','parcel','lpi_lot_id'),
  ('lot','parcel','title.lot'),
  ('plan','parcel','title.plan'),
  ('area','parcel','land_area'),
  ('owner_name','owner','name')
) AS m(sf, te, tf) ON true
WHERE sf.code = 'GENERIC_TITLE_CSV'
ON CONFLICT (source_format_id, source_field, target_entity, target_field) DO NOTHING;
