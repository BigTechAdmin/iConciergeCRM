-- =============================================================================
-- 0475: Applying from the resident app (16 November 2026).
--
-- Gloria, 16 November: Animals, My pool, My premises and Fire safety showed a
-- resident only what was already on their account, and nothing at all when
-- that was empty. "These should allow a customer to create applications/make
-- registrations through the app if it's visible to the customer."
--
-- A resident now applies from each screen. The application waits here until
-- an officer opens it in the module that owns it (Companion Animals, Pool &
-- Fire Safety, Food & Health) and approves it, which creates the record in
-- that module with the officer's checked details, or declines it with a
-- reason the resident is shown. Nothing a resident types goes straight onto a
-- council register.
--
--   animal          a new dog, cat or other animal to add to the register
--   pool            a pool to add to the pool barrier register
--   pool_inspection a barrier inspection asked for on a pool already listed
--   premises        a food or health business to add to the premises register
--   fire_building   a building with fire safety measures, so its annual fire
--                   safety statement can be lodged in the app
--
-- A property is only ever one the council's own records link to the resident
-- (property_role); otherwise the resident types the address. A self-declared
-- link is never treated as the council's record.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.resident_application (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference        text NOT NULL UNIQUE,
  kind             text NOT NULL,
  customer_id      uuid NOT NULL REFERENCES property.customer(id),
  property_id      uuid REFERENCES property.property(id),
  address_text     text,
  pool_id          uuid REFERENCES property.pool(id),
  details          jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'submitted',
  decision_note    text,
  booked_for       date,
  created_record_id  uuid,
  created_record_ref text,
  decided_by       uuid,
  decided_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resident_application_kind_chk CHECK (kind IN ('animal','pool','pool_inspection','premises','fire_building')),
  CONSTRAINT resident_application_status_chk CHECK (status IN ('submitted','approved','declined','withdrawn')),
  CONSTRAINT resident_application_pool_chk CHECK (kind <> 'pool_inspection' OR pool_id IS NOT NULL),
  CONSTRAINT resident_application_place_chk CHECK (kind = 'pool_inspection' OR property_id IS NOT NULL OR coalesce(trim(address_text), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_resident_application_customer ON property.resident_application (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_resident_application_kind ON property.resident_application (kind, status, created_at DESC);
DROP TRIGGER IF EXISTS trg_audit_resident_application ON property.resident_application;
CREATE TRIGGER trg_audit_resident_application AFTER INSERT OR UPDATE OR DELETE ON property.resident_application FOR EACH ROW EXECUTE FUNCTION audit.log_change();

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits)
VALUES ('RESAPP_NUMBER', 'Application from the resident app', 'APP', 1, 6) ON CONFLICT (code) DO NOTHING;
