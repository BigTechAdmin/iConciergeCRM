-- =============================================================================
-- 0168 — Idempotency keys (offline-safe writes).
-- The web app and the native mobile app keep working offline: mutating requests
-- are queued in a device outbox with a client-generated idempotency key and
-- replayed when connectivity returns. This table lets the server DEDUPE those
-- replays — if a request with a key it has already completed arrives again
-- (e.g. the original response was lost on a flaky link), the stored response is
-- returned instead of executing the write a second time. This is the core
-- data-integrity guarantee behind offline mode: a queued write can never
-- double-post no matter how many times it is retried.
--
-- Rows are short-lived (replays happen within hours of reconnecting); an
-- opportunistic prune on write keeps the table bounded, so no external job is
-- required for correctness.
-- Idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS platform.idempotency_key (
  key              text PRIMARY KEY,                 -- client-generated (UUID)
  method           text NOT NULL,
  path             text NOT NULL,
  status           text NOT NULL DEFAULT 'processing', -- processing | completed
  response_status  integer,
  response_body    jsonb,
  acting_user      uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz,
  CONSTRAINT idempotency_status_chk CHECK (status IN ('processing','completed'))
);
CREATE INDEX IF NOT EXISTS idx_idempotency_created ON platform.idempotency_key(created_at);
