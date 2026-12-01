-- =============================================================================
-- 0078_sr_location.sql  —  Service Requests: first-class location capture.
--
-- Most request types are about a place, so location is a built-in part of intake
-- (not a hand-added field). Each type declares how it wants a location captured:
--   * sr_request_type.location_mode  — 'required' | 'optional' | 'none'
-- and each request records which kind of location was chosen:
--   * service_request.location_kind  — 'linked_property' | 'address' | 'asset'
--                                       | 'street' | 'none'
-- (property_id / location_text already exist and hold the resolved location.)
-- Idempotent.
-- =============================================================================

ALTER TABLE property.sr_request_type
  ADD COLUMN IF NOT EXISTS location_mode text NOT NULL DEFAULT 'optional';

ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS location_kind text;
