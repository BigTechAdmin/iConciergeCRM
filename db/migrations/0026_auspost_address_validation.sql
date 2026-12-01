-- =============================================================================
-- 0026_auspost_address_validation.sql
-- Australia Post address validation for customer POSTAL addresses.
--
-- Stores, per customer, the result of validating the postal address against an
-- AMAS-certified source: the DPID (Delivery Point Identifier), a status, when it
-- was validated, and the generated 4-State Customer Barcode (bar-state string +
-- format control code) used for mail-out barcoding.
--
-- The AusPost provider connection itself lives in council.settings.auspost
-- (enabled / provider / apiUrl / apiKey), managed from the Administration screen
-- — so no credentials are hard-coded. Built "ready to connect": with no provider
-- configured, validation reports "not configured" rather than inventing a DPID.
-- =============================================================================

ALTER TABLE property.customer
  ADD COLUMN IF NOT EXISTS postal_dpid            text,
  ADD COLUMN IF NOT EXISTS postal_address_status  text NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS postal_validated_at    timestamptz,
  ADD COLUMN IF NOT EXISTS postal_barcode         text,   -- 4-state bar string, e.g. "AT..AT"
  ADD COLUMN IF NOT EXISTS postal_barcode_fcc     text;   -- Format Control Code, e.g. "11"

COMMENT ON COLUMN property.customer.postal_dpid IS 'Australia Post Delivery Point Identifier (8 digits) for the validated postal address.';
COMMENT ON COLUMN property.customer.postal_address_status IS 'unverified | valid | invalid | unconfigured';
COMMENT ON COLUMN property.customer.postal_barcode IS 'Australia Post 4-State Customer Barcode as a bar-state string (F/A/D/T).';

-- Seed a disabled AusPost config so the settings screen has something to read.
UPDATE platform.council
   SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{auspost}',
         COALESCE(settings->'auspost',
                  '{"enabled":false,"provider":"none","apiUrl":"","apiKey":""}'::jsonb), true)
 WHERE code IS NOT NULL;
