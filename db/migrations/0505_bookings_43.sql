-- =============================================================================
-- 0505  Bookings (build 43): BKG-08 to BKG-11.
--
--   Fleet       driver eligibility, maintenance blocks, key cabinets and Outlook
--               on the pool vehicle bookings of migration 0433.
--   Sportsgrounds  seasonal allocation rounds: clubs apply, the officer
--               allocates on a fixture grid, allocations become seasonal venue
--               bookings and invoices; wet weather closures; ground condition.
--   Internal rooms  venues marked internal, synced with an Exchange room
--               mailbox, a panel page per room, check-in and no-show release.
--   Libraries   a library management system connector (SIP2 or REST) for
--               member pricing, and loanable items with waitlists.
--
-- Add-only. Every switch arrives off, so a council that does nothing sees its
-- bookings behave exactly as before.
-- =============================================================================

-- ---- FLEET ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.fleet_settings (
  id                    int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  eligibility_required  boolean NOT NULL DEFAULT false,
  induction_required    boolean NOT NULL DEFAULT true,
  maintenance_blocks    boolean NOT NULL DEFAULT false,
  key_cabinet_enabled   boolean NOT NULL DEFAULT false,
  key_provider          text NOT NULL DEFAULT 'generic' CHECK (key_provider IN ('generic','keywatcher','traka')),
  key_base_url          text,
  key_site              text,
  key_secret            text,
  late_grace_minutes    int NOT NULL DEFAULT 15 CHECK (late_grace_minutes BETWEEN 0 AND 1440),
  outlook_enabled       boolean NOT NULL DEFAULT false,
  updated_at            timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.fleet_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS property.fleet_driver (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id             uuid NOT NULL UNIQUE REFERENCES property.employee(id) ON DELETE CASCADE,
  licence_number          text,
  licence_classes         text[] NOT NULL DEFAULT '{}',
  licence_expires         date,
  dl_licence_id           uuid REFERENCES property.dl_licence(id),
  verified_by             uuid,
  verified_at             timestamptz,
  induction_completed_on  date,
  key_credential          text,
  notes                   text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE property.plant ADD COLUMN IF NOT EXISTS licence_class_required text NOT NULL DEFAULT 'C';
ALTER TABLE property.plant ADD COLUMN IF NOT EXISTS key_id text;
ALTER TABLE property.plant ADD COLUMN IF NOT EXISTS exchange_mailbox text;

ALTER TABLE property.pool_vehicle_booking ADD COLUMN IF NOT EXISTS key_status text NOT NULL DEFAULT 'not_issued';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pool_booking_key_status_chk') THEN
    ALTER TABLE property.pool_vehicle_booking ADD CONSTRAINT pool_booking_key_status_chk CHECK (key_status IN ('not_issued','authorised','out','returned','revoked','failed'));
  END IF;
END $$;
ALTER TABLE property.pool_vehicle_booking ADD COLUMN IF NOT EXISTS key_authorisation_ref text;
ALTER TABLE property.pool_vehicle_booking ADD COLUMN IF NOT EXISTS key_authorised_at timestamptz;
ALTER TABLE property.pool_vehicle_booking ADD COLUMN IF NOT EXISTS key_out_at timestamptz;
ALTER TABLE property.pool_vehicle_booking ADD COLUMN IF NOT EXISTS key_in_at timestamptz;
ALTER TABLE property.pool_vehicle_booking ADD COLUMN IF NOT EXISTS key_late boolean NOT NULL DEFAULT false;
ALTER TABLE property.pool_vehicle_booking ADD COLUMN IF NOT EXISTS key_error text;
ALTER TABLE property.pool_vehicle_booking ADD COLUMN IF NOT EXISTS calendar_event_id text;
ALTER TABLE property.pool_vehicle_booking ADD COLUMN IF NOT EXISTS resource_event_id text;
ALTER TABLE property.pool_vehicle_booking ADD COLUMN IF NOT EXISTS calendar_error text;
ALTER TABLE property.pool_vehicle_booking ADD COLUMN IF NOT EXISTS calendar_synced_at timestamptz;

CREATE TABLE IF NOT EXISTS property.fleet_key_event (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id  uuid NOT NULL REFERENCES property.pool_vehicle_booking(id) ON DELETE CASCADE,
  event       text NOT NULL CHECK (event IN ('authorised','revoked','out','in','late','failed')),
  source      text NOT NULL CHECK (source IN ('cabinet','manual','system')),
  at          timestamptz NOT NULL DEFAULT now(),
  detail      text,
  created_by  uuid
);
CREATE INDEX IF NOT EXISTS ix_fleet_key_event_booking ON property.fleet_key_event (booking_id, at);

-- ---- SPORTSGROUNDS: SEASONAL ALLOCATION ---------------------------------------
CREATE TABLE IF NOT EXISTS property.sg_season (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                text NOT NULL UNIQUE,
  name                text NOT NULL,
  sport               text,
  starts_on           date NOT NULL,
  ends_on             date NOT NULL,
  applications_open   timestamptz,
  applications_close  timestamptz,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','allocating','issued','closed')),
  fee_category_id     uuid,
  required_documents  text[] NOT NULL DEFAULT '{insurance,child_safety}',
  slot_minutes        int NOT NULL DEFAULT 30 CHECK (slot_minutes IN (15,30,60)),
  day_start           time NOT NULL DEFAULT '06:00',
  day_end             time NOT NULL DEFAULT '22:00',
  notes               text,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sg_season_dates_chk CHECK (ends_on > starts_on)
);
CREATE TABLE IF NOT EXISTS property.sg_season_ground (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  season_id     uuid NOT NULL REFERENCES property.sg_season(id) ON DELETE CASCADE,
  venue_id      uuid NOT NULL REFERENCES property.venue(id),
  capacity      int NOT NULL DEFAULT 1 CHECK (capacity BETWEEN 1 AND 20),
  lit           boolean NOT NULL DEFAULT false,
  lights_until  time NOT NULL DEFAULT '21:00',
  UNIQUE (season_id, venue_id)
);
CREATE TABLE IF NOT EXISTS property.sg_application (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference        text NOT NULL UNIQUE,
  season_id        uuid NOT NULL REFERENCES property.sg_season(id),
  customer_id      uuid REFERENCES property.customer(id),
  organisation_id  uuid REFERENCES property.community_organisation(id),
  club_name        text NOT NULL,
  contact_name     text,
  contact_phone    text,
  contact_email    text,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','allocated','declined','withdrawn')),
  notes            text,
  decision_note    text,
  submitted_at     timestamptz,
  channel          text NOT NULL DEFAULT 'portal' CHECK (channel IN ('portal','staff')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.sg_team (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id       uuid NOT NULL REFERENCES property.sg_application(id) ON DELETE CASCADE,
  name                 text NOT NULL,
  age_group            text,
  players              int,
  need                 text NOT NULL DEFAULT 'training' CHECK (need IN ('training','match')),
  sessions             int NOT NULL DEFAULT 1 CHECK (sessions BETWEEN 1 AND 7),
  duration_minutes     int NOT NULL DEFAULT 90 CHECK (duration_minutes BETWEEN 15 AND 480),
  preferred_venue_ids  uuid[] NOT NULL DEFAULT '{}',
  preferred_days       int[] NOT NULL DEFAULT '{}',
  preferred_start      time,
  needs_lights         boolean NOT NULL DEFAULT false,
  sort_order           int NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS property.sg_allocation (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  season_id      uuid NOT NULL REFERENCES property.sg_season(id) ON DELETE CASCADE,
  team_id        uuid NOT NULL REFERENCES property.sg_team(id) ON DELETE CASCADE,
  venue_id       uuid NOT NULL REFERENCES property.venue(id),
  day_of_week    int NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time     time NOT NULL,
  end_time       time NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','cancelled')),
  series_id      uuid,
  series_number  text,
  bookings       int NOT NULL DEFAULT 0,
  skipped        int NOT NULL DEFAULT 0,
  issued_at      timestamptz,
  issue_note     text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sg_allocation_time_chk CHECK (end_time > start_time)
);
CREATE INDEX IF NOT EXISTS ix_sg_allocation_grid ON property.sg_allocation (season_id, venue_id, day_of_week);
CREATE TABLE IF NOT EXISTS property.sg_ground_condition (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id          uuid NOT NULL REFERENCES property.venue(id),
  inspected_on      date NOT NULL DEFAULT current_date,
  condition         text NOT NULL CHECK (condition IN ('good','fair','poor','closed')),
  notes             text,
  inspected_by      uuid,
  field_capture_id  uuid,
  closure_id        uuid,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.sg_weather_closure (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  closure_id  uuid NOT NULL,
  season_id   uuid REFERENCES property.sg_season(id),
  venue_ids   uuid[] NOT NULL,
  reason      text NOT NULL,
  clubs       int NOT NULL DEFAULT 0,
  notified    int NOT NULL DEFAULT 0,
  cancelled   int NOT NULL DEFAULT 0,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE IF NOT EXISTS meta.seq_sg_application;

-- ---- INTERNAL ROOMS -----------------------------------------------------------
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS is_internal boolean NOT NULL DEFAULT false;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS room_mailbox text;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS panel_token text;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS checkin_required boolean NOT NULL DEFAULT true;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS checkin_release_minutes int NOT NULL DEFAULT 15;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS layouts text[] NOT NULL DEFAULT '{}';
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS equipment text[] NOT NULL DEFAULT '{}';
CREATE UNIQUE INDEX IF NOT EXISTS uq_venue_panel_token ON property.venue (panel_token) WHERE panel_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS property.room_booking (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference         text NOT NULL UNIQUE,
  venue_id          uuid NOT NULL REFERENCES property.venue(id),
  booked_by         uuid,
  organiser         text,
  subject           text NOT NULL,
  start_at          timestamptz NOT NULL,
  end_at            timestamptz NOT NULL,
  attendees         int,
  layout            text,
  equipment         text[] NOT NULL DEFAULT '{}',
  status            text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','checked_in','released','cancelled')),
  source            text NOT NULL DEFAULT 'lgerp' CHECK (source IN ('lgerp','outlook')),
  outlook_event_id  text,
  sync_error        text,
  synced_at         timestamptz,
  checked_in_at     timestamptz,
  released_at       timestamptz,
  cancel_reason     text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT room_booking_time_chk CHECK (end_at > start_at),
  CONSTRAINT room_booking_no_overlap EXCLUDE USING gist (venue_id WITH =, tstzrange(start_at, end_at) WITH &&) WHERE (status IN ('booked','checked_in'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_room_booking_outlook ON property.room_booking (venue_id, outlook_event_id) WHERE outlook_event_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS property.room_sync_state (
  venue_id        uuid PRIMARY KEY REFERENCES property.venue(id) ON DELETE CASCADE,
  last_pulled_at  timestamptz,
  last_error      text,
  pulled          int NOT NULL DEFAULT 0
);
CREATE SEQUENCE IF NOT EXISTS meta.seq_room_booking;

-- ---- LIBRARIES ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.library_settings (
  id                      int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled                 boolean NOT NULL DEFAULT false,
  protocol                text NOT NULL DEFAULT 'sip2' CHECK (protocol IN ('sip2','rest')),
  vendor                  text,
  sip_host                text,
  sip_port                int,
  sip_institution         text,
  sip_login_user          text,
  rest_base_url           text,
  secret                  text,
  timeout_ms              int NOT NULL DEFAULT 5000 CHECK (timeout_ms BETWEEN 500 AND 30000),
  member_fee_category_id  uuid,
  guest_fee_category_id   uuid,
  updated_at              timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.library_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS library_rates boolean NOT NULL DEFAULT false;
ALTER TABLE property.venue_booking ADD COLUMN IF NOT EXISTS library_member_mask text;
ALTER TABLE property.venue_booking ADD COLUMN IF NOT EXISTS library_rate text;
ALTER TABLE property.venue_program ADD COLUMN IF NOT EXISTS library_event_ref text;

-- A member check keeps only the last digits of the number, never the whole of it.
CREATE TABLE IF NOT EXISTS property.library_check (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_mask  text NOT NULL,
  valid        boolean NOT NULL,
  engine       text NOT NULL,
  message      text,
  customer_id  uuid REFERENCES property.customer(id),
  checked_by   uuid,
  checked_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.library_item (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE,
  name            text NOT NULL,
  kind            text NOT NULL DEFAULT 'equipment' CHECK (kind IN ('laptop','kit','equipment','other')),
  branch_venue_id uuid REFERENCES property.venue(id),
  quantity        int NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 0 AND 1000),
  loan_days       int NOT NULL DEFAULT 14 CHECK (loan_days BETWEEN 1 AND 365),
  hold_days       int NOT NULL DEFAULT 3 CHECK (hold_days BETWEEN 1 AND 30),
  members_only    boolean NOT NULL DEFAULT true,
  description     text,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.library_loan (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference       text NOT NULL UNIQUE,
  item_id         uuid NOT NULL REFERENCES property.library_item(id),
  customer_id     uuid REFERENCES property.customer(id),
  member_mask     text,
  status          text NOT NULL DEFAULT 'waitlisted' CHECK (status IN ('waitlisted','reserved','out','returned','cancelled')),
  requested_at    timestamptz NOT NULL DEFAULT now(),
  reserved_until  date,
  out_at          timestamptz,
  due_on          date,
  returned_at     timestamptz,
  cancelled_at    timestamptz,
  notes           text,
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_library_loan_item ON property.library_loan (item_id, status, requested_at);
CREATE SEQUENCE IF NOT EXISTS meta.seq_library_loan;

-- ---- Timestamps and the audit trail -------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fleet_driver','sg_season','sg_application','room_booking','library_item'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['fleet_settings','fleet_driver','fleet_key_event','sg_season','sg_season_ground','sg_application','sg_team','sg_allocation',
                           'sg_ground_condition','room_booking','library_settings','library_item','library_loan'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

-- ---- The records classification placeholder for a club's seasonal application --
INSERT INTO platform.record_class_map (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
SELECT 'sg_application', NULL, 'Sportsground seasonal allocation application', NULL, 'council', 'Seasonal allocation {ref}',
  'Placeholder, and the disposal class is deliberately empty like every other register. '
  || 'This register is A CLUB''S SEASONAL APPLICATION: its teams and needs, the insurance and child safety documents, '
  || 'and the allocation the council issued. Map it to the class your council uses for facility hire.'
WHERE NOT EXISTS (SELECT 1 FROM platform.record_class_map WHERE register_code = 'sg_application' AND document_type IS NULL);

-- ---- Reporting ----------------------------------------------------------------
INSERT INTO reporting.catalogue (view_name, source, description, columns) VALUES
  ('sg_allocation', 'property.sg_allocation', 'Sportsground seasonal allocations: ground, day, time and the bookings they became.',
     ARRAY['id','season_id','team_id','venue_id','day_of_week','start_time','end_time','status','series_number','bookings','issued_at']),
  ('room_booking', 'property.room_booking', 'Internal room bookings: room, times, source (iConciergeCRM or Outlook), check-in and release. No subject text.',
     ARRAY['id','reference','venue_id','start_at','end_at','attendees','layout','status','source','checked_in_at','released_at','created_at']),
  ('library_loan', 'property.library_loan', 'Library equipment loans and waitlists.',
     ARRAY['id','reference','item_id','status','requested_at','reserved_until','out_at','due_on','returned_at'])
ON CONFLICT (view_name) DO UPDATE SET source = EXCLUDED.source, description = EXCLUDED.description, columns = EXCLUDED.columns;
SELECT * FROM reporting.rebuild_views();
