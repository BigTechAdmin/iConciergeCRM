-- =============================================================================
-- 0150_sr_soft_delete.sql — soft-delete for service requests (records retention).
--
-- "Delete" previously ran a hard DELETE, cascading away the request and its
-- comments, attachments, status history and corroborations — destroying records
-- a NSW council is obliged to retain, and 404-ing any resident who had already
-- seen the request in the app. This adds a soft-delete marker so a deleted
-- request is hidden from every list/detail/duplicate/dashboard view but the row
-- and its history are preserved.
-- =============================================================================

ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE INDEX IF NOT EXISTS ix_service_request_not_deleted
  ON property.service_request (deleted_at) WHERE deleted_at IS NULL;
