-- =============================================================================
-- 0176_community_events.sql — Community Engagement events calendar.
--
-- A first-class community EVENT (town-hall meeting, workshop, consultation
-- drop-in, grant round briefing, community celebration, market day…) that the
-- Customer Experience team schedules on a calendar. Each event carries a default
-- target AUDIENCE (the same {segmentCodes/segmentIds/orgType/inLga/suburb} filter
-- the mail-outs and reminders already use), so a reminder for the event goes to
-- the appropriate community group or segment.
--
-- Event reminders reuse the existing property.community_reminder engine (audience
-- resolution + the simulator send that logs an outbound message on every
-- contact's timeline) — we only add an event_id link so a reminder can belong to
-- an event and inherit its details. Per-council (schema property), audited,
-- idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.community_event (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title           text NOT NULL,
  category        text NOT NULL DEFAULT 'meeting',   -- meeting | workshop | consultation | briefing | celebration | market | other
  start_at        timestamptz NOT NULL,
  end_at          timestamptz,
  all_day         boolean NOT NULL DEFAULT false,
  location        text,
  description     text,
  organisation_id uuid REFERENCES property.community_organisation(id) ON DELETE SET NULL,  -- host / partner org
  audience        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- default target group/segment for this event's reminders
  status          text NOT NULL DEFAULT 'planned',      -- planned | published | cancelled | completed
  created_by      uuid,
  updated_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_event_category_chk CHECK (category IN ('meeting','workshop','consultation','briefing','celebration','market','other')),
  CONSTRAINT community_event_status_chk   CHECK (status IN ('planned','published','cancelled','completed')),
  CONSTRAINT community_event_time_chk      CHECK (end_at IS NULL OR end_at >= start_at)
);
CREATE INDEX IF NOT EXISTS idx_comm_event_start ON property.community_event (start_at);
CREATE INDEX IF NOT EXISTS idx_comm_event_status ON property.community_event (status);

-- Link a reminder to an event (optional). When set, running the reminder composes
-- an event-aware message (date, time, location) and, by default, uses the event's
-- audience. ON DELETE CASCADE: deleting an event removes its scheduled reminders.
ALTER TABLE property.community_reminder
  ADD COLUMN IF NOT EXISTS event_id uuid REFERENCES property.community_event(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_comm_reminder_event ON property.community_reminder (event_id);

-- Timestamps + audit
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_comm_event_ts') THEN
    CREATE TRIGGER trg_comm_event_ts    BEFORE INSERT OR UPDATE ON property.community_event FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_audit_comm_event') THEN
    CREATE TRIGGER trg_audit_comm_event AFTER INSERT OR UPDATE OR DELETE ON property.community_event FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
END $$;
