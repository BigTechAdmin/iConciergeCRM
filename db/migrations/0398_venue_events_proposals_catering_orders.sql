/* =============================================================================
 * 0398 VENUE EVENTS: STATUS PIPELINES, PROPOSALS AND CONTRACTS, CATERING,
 * EVENT ORDERS AND RUN SHEETS, AND REMINDER RULES (M18 BR-08 to BR-12)
 *
 * AN EVENT is a performance, exhibition, catered function or workshop, linked
 * to one or more bookings. Each kind of event has its own status pipeline,
 * which a council adds to, renames and reorders without a release. A major
 * event cannot pass a status that needs a signed contract until it has one.
 * Every status change is recorded with who and when.
 *
 * A PROPOSAL is issued from an enquiry: the spaces and times (held tentatively
 * until it expires), resources, catering and fees, sent to the hirer with a
 * secure link. Accepting it confirms the holds as bookings and produces the
 * hire contract, which the hirer accepts by name; both are kept on the event.
 * An expired proposal's holds lapse by themselves.
 *
 * CATERING is a venue's menus and packages, per head or per item, with minimum
 * numbers and a cut-off for final numbers after which only staff can change
 * them. Per-head items follow the event's numbers.
 *
 * AN EVENT ORDER (the banquet event order for a catered function) is produced
 * from the event in one step: contacts, spaces and set-up, timings, catering
 * and dietary notes, resources, staffing and instructions, with the run sheet.
 * Each issue is a version; a change to catering or timings flags it for
 * reissue. It is sent to the internal teams named on the event.
 *
 * REMINDER RULES send a message a set number of days before a booking or event
 * (insurance due, final numbers, the booking itself), per venue or kind of
 * event, never for a cancelled booking, and kept on the record.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.venue_event_status (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type_id  uuid REFERENCES property.venue_event_type(id) ON DELETE CASCADE,
  code           text NOT NULL,
  name           text NOT NULL,
  seq            int NOT NULL,
  needs_contract boolean NOT NULL DEFAULT false,
  is_final       boolean NOT NULL DEFAULT false,
  is_cancelled   boolean NOT NULL DEFAULT false,
  is_active      boolean NOT NULL DEFAULT true,
  UNIQUE NULLS NOT DISTINCT (event_type_id, code)
);
INSERT INTO property.venue_event_status (event_type_id, code, name, seq, needs_contract, is_final, is_cancelled) VALUES
  (NULL, 'enquiry', 'Enquiry', 1, false, false, false),
  (NULL, 'proposal_sent', 'Proposal sent', 2, false, false, false),
  (NULL, 'contract_signed', 'Contract signed', 3, false, false, false),
  (NULL, 'confirmed', 'Confirmed', 4, true, false, false),
  (NULL, 'in_delivery', 'In delivery', 5, true, false, false),
  (NULL, 'completed', 'Completed', 6, true, true, false),
  (NULL, 'cancelled', 'Cancelled', 7, false, true, true)
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS property.venue_event (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_number    text UNIQUE NOT NULL,
  name            text NOT NULL,
  event_type_id   uuid REFERENCES property.venue_event_type(id) ON DELETE SET NULL,
  is_major        boolean NOT NULL DEFAULT false,
  status_code     text NOT NULL DEFAULT 'enquiry',
  customer_id     uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  contact_name    text,
  contact_email   text,
  contact_phone   text,
  attendees       int,
  starts_at       timestamptz,
  ends_at         timestamptz,
  dietary_notes   text,
  setup_notes     text,
  staffing_notes  text,
  instructions    text,
  internal_teams  text,
  final_numbers_cutoff date,
  contract_accepted_at timestamptz,
  contract_accepted_name text,
  contract_text   text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_venue_event_status ON property.venue_event (status_code);
ALTER TABLE property.venue_booking ADD COLUMN IF NOT EXISTS event_id uuid REFERENCES property.venue_event(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_venue_booking_event ON property.venue_booking (event_id) WHERE event_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS property.venue_event_status_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES property.venue_event(id) ON DELETE CASCADE,
  from_code   text,
  to_code     text NOT NULL,
  note        text,
  changed_by  uuid,
  changed_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.venue_run_item (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES property.venue_event(id) ON DELETE CASCADE,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz,
  activity    text NOT NULL,
  responsible text,
  location    text
);
CREATE INDEX IF NOT EXISTS idx_venue_run_item ON property.venue_run_item (event_id, starts_at);

CREATE TABLE IF NOT EXISTS property.venue_proposal (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        uuid NOT NULL REFERENCES property.venue_event(id) ON DELETE CASCADE,
  proposal_number text UNIQUE NOT NULL,
  token_hash      text UNIQUE NOT NULL,
  status          text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','accepted','declined','expired','withdrawn')),
  expires_at      timestamptz NOT NULL,
  snapshot        jsonb NOT NULL,
  total           numeric(14,2) NOT NULL DEFAULT 0,
  message         text,
  accepted_at     timestamptz,
  accepted_name   text,
  accepted_ip     text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.venue_catering_item (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id      uuid REFERENCES property.venue(id) ON DELETE CASCADE,
  caterer       text,
  name          text NOT NULL,
  description   text,
  pricing       text NOT NULL DEFAULT 'per_head' CHECK (pricing IN ('per_head','per_item')),
  price         numeric(12,2) NOT NULL DEFAULT 0,
  min_quantity  int NOT NULL DEFAULT 0,
  in_portal     boolean NOT NULL DEFAULT false,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.venue_event_catering (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES property.venue_event(id) ON DELETE CASCADE,
  item_id       uuid NOT NULL REFERENCES property.venue_catering_item(id),
  quantity      int,
  serve_at      timestamptz,
  notes         text,
  UNIQUE (event_id, item_id)
);

CREATE TABLE IF NOT EXISTS property.venue_event_order (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES property.venue_event(id) ON DELETE CASCADE,
  version       int NOT NULL,
  content_hash  text NOT NULL,
  html          text NOT NULL,
  issued_by     uuid,
  issued_at     timestamptz NOT NULL DEFAULT now(),
  sent_to       text,
  UNIQUE (event_id, version)
);

CREATE TABLE IF NOT EXISTS property.venue_reminder_rule (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id       uuid REFERENCES property.venue(id) ON DELETE CASCADE,
  event_type     text,
  kind           text NOT NULL CHECK (kind IN ('booking','insurance','final_numbers','payment','custom')),
  days_before    int NOT NULL CHECK (days_before >= 0),
  subject        text NOT NULL,
  body           text NOT NULL,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.venue_reminder_sent (
  rule_id     uuid NOT NULL REFERENCES property.venue_reminder_rule(id) ON DELETE CASCADE,
  booking_id  uuid NOT NULL REFERENCES property.venue_booking(id) ON DELETE CASCADE,
  sent_at     timestamptz NOT NULL DEFAULT now(),
  delivered   boolean NOT NULL DEFAULT false,
  PRIMARY KEY (rule_id, booking_id)
);

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('VENUE_EVENT_NUMBER', 'Venue event number', 'EV', 1, 5),
  ('VENUE_PROPOSAL_NUMBER', 'Venue proposal number', 'PR', 1, 5)
ON CONFLICT (code) DO NOTHING;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['venue_event_status','venue_event','venue_event_status_log','venue_run_item','venue_proposal','venue_catering_item','venue_event_catering','venue_event_order','venue_reminder_rule','venue_reminder_sent'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
