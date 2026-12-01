-- =============================================================================
-- 0025_customer_module.sql
-- Turns property.customer into a first-class Customer module record: name parts,
-- second phone (mobile), account fields, pensioner/consent, a postal address
-- (for customers with no linked property), soft-delete + merge bookkeeping, and
-- a residential status on the property link. Plus a name-compose trigger, audit
-- logging and indexes to support duplicate detection on email/mobile.
--
-- Nothing here removes or renames an existing column, so property ownership,
-- addRole and transferOwnership keep working exactly as before.
-- =============================================================================

ALTER TABLE property.customer
  ADD COLUMN IF NOT EXISTS title_id            uuid REFERENCES meta.lookup_value(id),
  ADD COLUMN IF NOT EXISTS first_name          text,
  ADD COLUMN IF NOT EXISTS middle_names        text,
  ADD COLUMN IF NOT EXISTS last_name           text,
  ADD COLUMN IF NOT EXISTS business_name       text,
  ADD COLUMN IF NOT EXISTS mobile              text,
  ADD COLUMN IF NOT EXISTS company_category_id uuid REFERENCES meta.lookup_value(id),
  ADD COLUMN IF NOT EXISTS customer_type_id    uuid REFERENCES meta.lookup_value(id),
  ADD COLUMN IF NOT EXISTS debtor_number       text,
  ADD COLUMN IF NOT EXISTS subsidy_percentage  numeric,
  ADD COLUMN IF NOT EXISTS is_pensioner        boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS consent_given       boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS consent_at          timestamptz,
  ADD COLUMN IF NOT EXISTS postal_line1        text,
  ADD COLUMN IF NOT EXISTS postal_line2        text,
  ADD COLUMN IF NOT EXISTS postal_suburb       text,
  ADD COLUMN IF NOT EXISTS postal_state        text,
  ADD COLUMN IF NOT EXISTS postal_postcode     text,
  ADD COLUMN IF NOT EXISTS is_active           boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS merged_into_id      uuid REFERENCES property.customer(id),
  ADD COLUMN IF NOT EXISTS created_by          uuid,
  ADD COLUMN IF NOT EXISTS updated_by          uuid;

-- Residential status on the property link ("I live in and own this property",
-- "I own and do not live in this property", "I rent and live here", ...).
ALTER TABLE property.property_role
  ADD COLUMN IF NOT EXISTS residential_status_id uuid REFERENCES meta.lookup_value(id);

-- ---- Keep full_name composed from the parts (natural order: First Last) ------
-- Legacy rows that only set full_name directly (property addRole / transfer) are
-- left untouched; we only recompose when name parts or a business name are given.
CREATE OR REPLACE FUNCTION property.maintain_customer_name() RETURNS trigger AS $$
BEGIN
  IF NEW.business_name IS NOT NULL AND btrim(NEW.business_name) <> '' THEN
    NEW.full_name := btrim(NEW.business_name);
  ELSIF (NEW.first_name IS NOT NULL AND btrim(NEW.first_name) <> '')
     OR (NEW.last_name  IS NOT NULL AND btrim(NEW.last_name)  <> '') THEN
    NEW.full_name := btrim(regexp_replace(
      concat_ws(' ', NULLIF(btrim(NEW.first_name),''), NULLIF(btrim(NEW.middle_names),''), NULLIF(btrim(NEW.last_name),'')),
      '\s+', ' ', 'g'));
  END IF;
  IF NEW.full_name IS NULL OR btrim(NEW.full_name) = '' THEN
    NEW.full_name := COALESCE(NULLIF(btrim(NEW.business_name),''), 'Unnamed customer');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_customer_name ON property.customer;
CREATE TRIGGER trg_customer_name BEFORE INSERT OR UPDATE ON property.customer
  FOR EACH ROW EXECUTE FUNCTION property.maintain_customer_name();

-- ---- Audit every customer change (feeds the 360 view + Check-Database) -------
DROP TRIGGER IF EXISTS trg_audit_customer ON property.customer;
CREATE TRIGGER trg_audit_customer AFTER INSERT OR UPDATE OR DELETE ON property.customer
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---- Indexes to support duplicate detection on email / mobile ---------------
CREATE INDEX IF NOT EXISTS idx_customer_email  ON property.customer (email)  WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_customer_mobile ON property.customer (mobile) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_customer_active ON property.customer (is_active);
