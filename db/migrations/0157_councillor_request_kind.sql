-- =============================================================================
-- 0157 — Councillor Requests
-- -----------------------------------------------------------------------------
-- Councillor Requests are handled through the same engine as Service Requests
-- (same catalogue, workflow, SLA, comments, communications, history, finalise,
-- fees and attachments), but they are a distinct staff work area: councillors
-- lodge them (e.g. "Claim for Reimbursement") and residents never see them.
--
-- Rather than duplicate the whole subsystem we discriminate a request TYPE by
-- `kind`: 'service' (the default — ordinary CRM service requests) or
-- 'councillor'. Every screen and API that lists types or requests can then be
-- scoped to one kind, keeping the two areas cleanly separated while sharing all
-- the machinery. A request's kind is inherited from its type, so no column is
-- needed on service_request itself.
-- =============================================================================

ALTER TABLE property.sr_request_type
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'service';

-- Constrain to the known values. Added separately + guarded so re-runs are safe.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sr_request_type_kind_chk'
  ) THEN
    ALTER TABLE property.sr_request_type
      ADD CONSTRAINT sr_request_type_kind_chk CHECK (kind IN ('service', 'councillor'));
  END IF;
END $$;

-- Existing types are all ordinary service requests.
UPDATE property.sr_request_type SET kind = 'service' WHERE kind IS NULL;

-- Scoped catalogue lookups (list types / requests by kind) hit this.
CREATE INDEX IF NOT EXISTS idx_sr_request_type_kind ON property.sr_request_type(kind);
