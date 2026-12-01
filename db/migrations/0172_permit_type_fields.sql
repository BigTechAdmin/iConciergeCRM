-- =============================================================================
-- 0172 — Per-permit-type custom fields.
--   A permit type can define the extra fields a permit of that type must
--   collect (e.g. a Busking permit asks for "Performance Type"). Values are
--   stored on the permit's existing custom_data JSONB, keyed by field code.
-- Idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.permit_type_field (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_type_id uuid NOT NULL REFERENCES property.permit_type(id) ON DELETE CASCADE,
  code           text NOT NULL,
  label          text NOT NULL,
  field_type     text NOT NULL DEFAULT 'text',   -- text | textarea | number | date | select | checkbox
  options        jsonb NOT NULL DEFAULT '[]'::jsonb,  -- choices for 'select'
  required       boolean NOT NULL DEFAULT false,
  help_text      text,
  sort_order     integer NOT NULL DEFAULT 100,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT permit_type_field_type_chk CHECK (field_type IN ('text','textarea','number','date','select','checkbox')),
  CONSTRAINT permit_type_field_code_uq UNIQUE (permit_type_id, code)
);
CREATE INDEX IF NOT EXISTS idx_permit_type_field ON property.permit_type_field(permit_type_id, sort_order);

-- timestamp + audit triggers
DROP TRIGGER IF EXISTS trg_permit_type_field_ts ON property.permit_type_field;
CREATE TRIGGER trg_permit_type_field_ts BEFORE INSERT OR UPDATE ON property.permit_type_field FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_permit_type_field ON property.permit_type_field;
CREATE TRIGGER trg_audit_permit_type_field AFTER INSERT OR UPDATE OR DELETE ON property.permit_type_field FOR EACH ROW EXECUTE FUNCTION audit.log_change();
