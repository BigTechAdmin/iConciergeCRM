-- =============================================================================
-- 0034_hide_owner_contact_phone.sql
-- The property "Owner Contact Phone" field is redundant: owners are now linked to
-- the customer register, and the customer record holds their phone/mobile. This
-- hides the property-level field from the create/edit form, the read-only view
-- and grids. The field and any existing data are kept (a council can re-enable it
-- under Configure Fields if they ever want it back).
-- =============================================================================

UPDATE meta.field_definition
   SET is_visible = false
 WHERE code = 'owner_contact_phone'
   AND entity_id = (SELECT id FROM meta.entity_definition WHERE code = 'property');
