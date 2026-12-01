-- =============================================================================
-- 0018_additional_information_group.sql
-- Custom fields were grouped under a heading called "Custom" on the property
-- view. Rename that group to "Additional Information" (applies to any existing
-- custom fields; new ones default to it too — see metadata.service).
-- =============================================================================
UPDATE meta.field_definition
   SET field_group = 'Additional Information'
 WHERE is_custom = true
   AND (field_group IS NULL OR field_group = 'Custom');
