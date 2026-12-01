-- =============================================================================
-- 0173 — Dangerous / menacing dog register (companion animals).
--   A property-linked record of a declared dangerous dog, reached from the
--   property action menu (Add a dangerous dog / View dangerous dog), matching
--   the iConciergeCRM staff workflow.
-- Idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.dangerous_dog (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id       uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
  is_dangerous      boolean NOT NULL DEFAULT true,   -- "Is there a dangerous dog at this property?"
  dog_name          text,
  breed             text,
  colour            text,
  microchip_number  text,
  registration_tag  text,
  declaration_type  text NOT NULL DEFAULT 'dangerous',  -- dangerous | menacing | restricted
  declared_date     date NOT NULL DEFAULT current_date,
  photo_ref         text,               -- optional photo filename / reference
  notes             text,
  status            text NOT NULL DEFAULT 'active',     -- active | revoked
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dangerous_dog_decl_chk CHECK (declaration_type IN ('dangerous','menacing','restricted')),
  CONSTRAINT dangerous_dog_status_chk CHECK (status IN ('active','revoked'))
);
CREATE INDEX IF NOT EXISTS idx_dangerous_dog_property ON property.dangerous_dog(property_id);

DROP TRIGGER IF EXISTS trg_dangerous_dog_ts ON property.dangerous_dog;
CREATE TRIGGER trg_dangerous_dog_ts BEFORE INSERT OR UPDATE ON property.dangerous_dog FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_dangerous_dog ON property.dangerous_dog;
CREATE TRIGGER trg_audit_dangerous_dog AFTER INSERT OR UPDATE OR DELETE ON property.dangerous_dog FOR EACH ROW EXECUTE FUNCTION audit.log_change();
