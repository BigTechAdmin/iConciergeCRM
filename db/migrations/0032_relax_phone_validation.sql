-- =============================================================================
-- 0032_relax_phone_validation.sql
-- The demo "Owner Contact Phone" field shipped with a very strict landline mask
-- (only "(02) 1234 5678" was accepted), which rejected valid numbers and blocked
-- imports. It was never mandatory — this just relaxes the format so any
-- reasonable Australian number (landline or mobile, with/without spaces or
-- brackets) is accepted, and removes the forced input mask.
-- =============================================================================

UPDATE meta.field_definition
   SET validation_regex = '^[0-9()+\- ]{6,20}$',
       validation_error_message = 'Enter a valid phone number',
       input_mask = NULL
 WHERE code = 'owner_contact_phone'
   AND entity_id = (SELECT id FROM meta.entity_definition WHERE code = 'property');
