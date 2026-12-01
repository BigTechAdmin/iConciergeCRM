-- =============================================================================
-- 0151_waste_booking_activity.sql — comments + activity history for waste bookings.
--
-- The waste booking action menu previously offered View / Edit / Cancel /
-- Complete but had no Comment, Communications or History — unlike service
-- requests, which have all three. This adds a per-booking activity trail that
-- captures the lifecycle (created, rescheduled, collected, cancelled) and staff
-- comments, with a flag for comments that are shared with the customer.
--
-- Communications reuse the shared property.communication table (entity_code =
-- 'waste_booking'), so no new table is needed for those.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.waste_booking_event (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id     uuid NOT NULL REFERENCES property.waste_booking(id) ON DELETE CASCADE,
  event_type     text NOT NULL,                    -- created | rescheduled | collected | cancelled | comment | …
  detail         text,
  is_internal    boolean NOT NULL DEFAULT true,     -- false = a comment shared with the customer
  actor_user_id  uuid,
  actor_name     text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_waste_booking_event_booking
  ON property.waste_booking_event (booking_id, created_at);
