-- =============================================================================
-- 0104_certificate_applicant_customer.sql — link a certificate's applicant to a
-- customer record (instead of only a free-text name), so certificates join the
-- cross-module "applicant → customer" model used by DAs and permits and surface
-- on the Customer 360's Applications & Permits tab. Idempotent.
-- =============================================================================
ALTER TABLE property.certificate
  ADD COLUMN IF NOT EXISTS applicant_customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_certificate_applicant ON property.certificate (applicant_customer_id);
