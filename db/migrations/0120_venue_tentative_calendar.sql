-- =============================================================================
-- 0120_venue_tentative_calendar.sql
--   Tentative ("provisional hold") bookings + council-configurable rules.
--
--   A tentative booking holds the slot (blocks other bookings) for a limited
--   time — after which, if it hasn't been confirmed, the hold lapses and the
--   slot frees up. Different councils run this differently, so the rule is a
--   council-wide default with an optional per-venue override:
--     • tentative_enabled     — are provisional holds allowed at all?
--     • tentative_hold_hours  — how long a hold lasts before it must be confirmed
--     • tentative_customer_enabled — may customers self-serve a hold (native app)?
-- =============================================================================

-- Council-wide venue settings (single row, id=1 — same pattern as the other
-- module settings tables).
CREATE TABLE IF NOT EXISTS property.venue_settings (
  id                          int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  tentative_enabled           boolean NOT NULL DEFAULT true,
  tentative_hold_hours        numeric NOT NULL DEFAULT 48,
  tentative_customer_enabled  boolean NOT NULL DEFAULT true,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.venue_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Per-venue override (NULL = inherit the council-wide setting).
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS tentative_enabled    boolean;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS tentative_hold_hours numeric;

-- When a tentative hold expires (NULL for firm bookings). status gains
-- 'tentative' (an active hold) and 'lapsed' (an expired hold, slot freed).
ALTER TABLE property.venue_booking ADD COLUMN IF NOT EXISTS hold_expires_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_venue_booking_hold
  ON property.venue_booking (hold_expires_at) WHERE status = 'tentative';
