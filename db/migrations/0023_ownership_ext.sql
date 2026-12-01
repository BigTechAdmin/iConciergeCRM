-- =============================================================================
-- 0023_ownership_ext.sql
-- Extend property roles: more role types (occupiers/tenants/mortgagee/trustee/
-- government/community) and ownership/transfer detail.
-- =============================================================================
ALTER TABLE property.property_role DROP CONSTRAINT IF EXISTS property_role_role_check;
ALTER TABLE property.property_role
  ADD CONSTRAINT property_role_role_check CHECK (role IN (
    'owner','ratepayer','occupier','agent','notice',
    'tenant','leaseholder','commercial_tenant','government','community','mortgagee','trustee'));

ALTER TABLE property.property_role
  ADD COLUMN IF NOT EXISTS ownership_type    text,
  ADD COLUMN IF NOT EXISTS purchase_date     date,
  ADD COLUMN IF NOT EXISTS sale_price        numeric,
  ADD COLUMN IF NOT EXISTS transfer_date     date,
  ADD COLUMN IF NOT EXISTS land_registry_ref text;
