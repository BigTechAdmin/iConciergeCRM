-- =============================================================================
-- 0111_sr_duplicate_detection.sql — "already reported?" detection for service
-- requests. Before a customer submits a request the system looks for an open
-- request of the same TYPE at the same LOCATION and, if found, offers to add the
-- customer's report to the existing one instead of creating a duplicate. Each
-- added report is a corroboration — captured privately so an officer can see how
-- many residents reported the issue, without exposing any reporter to another.
-- Idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.sr_corroboration (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id   uuid NOT NULL REFERENCES property.service_request(id) ON DELETE CASCADE,
  customer_id  uuid REFERENCES property.customer(id) ON DELETE SET NULL,  -- who also reported it (private)
  note         text,                                                       -- their optional extra detail
  source       text NOT NULL DEFAULT 'duplicate_check',                    -- how the corroboration arose
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sr_corroboration_request ON property.sr_corroboration (request_id);
