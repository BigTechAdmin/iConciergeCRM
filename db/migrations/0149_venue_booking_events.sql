-- =============================================================================
-- 0149_venue_booking_events.sql — activity/history trail for venue bookings.
--
-- A booking moves through tentative → requested → approved → confirmed →
-- completed / cancelled / declined, and money moves against it (payments,
-- refunds, bond held / refunded / forfeited). Until now none of that was
-- recorded anywhere a staff member could see. Service requests already keep a
-- History timeline; this brings venue bookings to the same standard so the
-- booking's View screen can show who did what, and when.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.venue_booking_event (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id     uuid NOT NULL REFERENCES property.venue_booking(id) ON DELETE CASCADE,
  event_type     text NOT NULL,
  detail         text,
  actor_user_id  uuid,
  actor_name     text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_venue_booking_event_booking
  ON property.venue_booking_event (booking_id, created_at);
