-- =============================================================================
-- 0148_sr_anonymous.sql — explicit "Anonymous" reporter on service requests.
--
-- iConciergeCRM's request-creation flow lets staff lodge a request against an
-- "Anonymous Customer" instead of a named customer (e.g. a phoned-in report where
-- the caller won't identify themselves). LGERP already allowed a request with no
-- customer, but nothing distinguished "deliberately anonymous" from "customer not
-- filled in yet", and such requests showed a blank reporter.
--
-- This adds an explicit flag so the request reads as "Anonymous" everywhere and
-- the intent is recorded. An anonymous request never carries a customer link.
-- =============================================================================

ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS is_anonymous boolean NOT NULL DEFAULT false;

-- An anonymous request must not also be linked to a named customer.
UPDATE property.service_request SET customer_id = NULL WHERE is_anonymous = true AND customer_id IS NOT NULL;
