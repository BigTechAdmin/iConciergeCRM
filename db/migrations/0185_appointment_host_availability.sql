-- =============================================================================
-- 0185_appointment_host_availability.sql — when each Concierge host can actually
-- be met.
--
-- The resident app used to offer every half hour from 9am to 4:30pm, every day of
-- the week, for every host: a fixed list baked into the phone. A resident could
-- ask to see the Mayor at 9am on a Sunday, or at a time already taken, and only
-- found out when the request was refused (or when somebody rang them back). The
-- availability now lives here, next to the appointments it governs, so one answer
-- drives both what the app offers and what the API accepts.
--
-- available_days is a comma-separated list of ISO weekdays (1=Mon … 7=Sun), which
-- reads plainly in the staff screen and needs no extra table for what is a handful
-- of tick-boxes per host.
-- =============================================================================

ALTER TABLE property.appointment_host
  ADD COLUMN IF NOT EXISTS available_days  text NOT NULL DEFAULT '1,2,3,4,5',
  ADD COLUMN IF NOT EXISTS available_from  time NOT NULL DEFAULT '09:00',
  ADD COLUMN IF NOT EXISTS available_to    time NOT NULL DEFAULT '17:00',
  ADD COLUMN IF NOT EXISTS slot_minutes    int  NOT NULL DEFAULT 30,
  -- How far ahead a resident must ask. 0 = later today is fine.
  ADD COLUMN IF NOT EXISTS min_notice_hours int NOT NULL DEFAULT 24;
