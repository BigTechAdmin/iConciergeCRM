-- =============================================================================
-- 0028_communications.sql
-- A shared communications / notes log. One table serves BOTH customers and
-- properties (entity_code + record_id), so staff can record letters, emails,
-- SMS, phone calls, meetings, notices and free-text notes against either — with
-- a timeline, direction (in/out/internal) and who logged it.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.communication (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_code  text NOT NULL,                              -- 'customer' | 'property'
  record_id    uuid NOT NULL,
  kind         text NOT NULL DEFAULT 'note',              -- note | phone | email | sms | letter | meeting | notice
  direction    text NOT NULL DEFAULT 'internal',          -- inbound | outbound | internal
  subject      text,
  body         text,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT communication_kind_chk CHECK (kind IN ('note','phone','email','sms','letter','meeting','notice')),
  CONSTRAINT communication_dir_chk  CHECK (direction IN ('inbound','outbound','internal'))
);

CREATE INDEX IF NOT EXISTS idx_communication_entity
  ON property.communication (entity_code, record_id, occurred_at DESC);

DROP TRIGGER IF EXISTS trg_audit_communication ON property.communication;
CREATE TRIGGER trg_audit_communication AFTER INSERT OR UPDATE OR DELETE
  ON property.communication FOR EACH ROW EXECUTE FUNCTION audit.log_change();
