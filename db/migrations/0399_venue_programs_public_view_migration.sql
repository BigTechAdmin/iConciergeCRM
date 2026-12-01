/* =============================================================================
 * 0399 PROGRAMS WITH AGE LIMITS AND WAITLISTS, THE PUBLIC VENUE VIEW, AND
 * BRINGING BOOKINGS ACROSS FROM ANOTHER SYSTEM (M18 BR-13, BR-16, BR-18)
 *
 * PROGRAMS. Workshops, classes and school holiday programs: sessions, a
 * capacity, a fee, and an age range checked at registration against the
 * participant's date of birth. A parent registers their children as
 * participants on their own account. When a program is full a registration
 * joins the waitlist; when a place comes free the next person is offered it
 * automatically, with a time limit to accept, and pays on accepting. An offer
 * not accepted in time lapses and moves on. Attendance is marked per session,
 * and the waitlist's offers, acceptances and lapses are reported.
 *
 * THE PUBLIC VIEW. Venues and their free and booked times can be seen without
 * an account; signing in is needed only to book. A council can keep a venue
 * off the public view, or show it without its details. No hirer is named.
 *
 * MIGRATION. A booking brought across from the incumbent system keeps its
 * reference there, so a second trial load updates rather than duplicates.
 * ========================================================================== */
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS show_publicly boolean NOT NULL DEFAULT true;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS public_details boolean NOT NULL DEFAULT true;
ALTER TABLE property.venue_booking ADD COLUMN IF NOT EXISTS legacy_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS uq_venue_booking_legacy ON property.venue_booking (legacy_ref) WHERE legacy_ref IS NOT NULL;
ALTER TABLE property.venue_booking ADD COLUMN IF NOT EXISTS legacy_paid numeric(12,2);

CREATE TABLE IF NOT EXISTS property.venue_program (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text UNIQUE NOT NULL,
  name            text NOT NULL,
  description     text,
  venue_id        uuid REFERENCES property.venue(id) ON DELETE SET NULL,
  min_age         int CHECK (min_age IS NULL OR min_age >= 0),
  max_age         int CHECK (max_age IS NULL OR max_age >= 0),
  capacity        int NOT NULL CHECK (capacity > 0),
  fee             numeric(12,2) NOT NULL DEFAULT 0,
  offer_hours     int NOT NULL DEFAULT 48 CHECK (offer_hours BETWEEN 1 AND 720),
  registrations_open boolean NOT NULL DEFAULT true,
  legacy_ref      text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (min_age IS NULL OR max_age IS NULL OR min_age <= max_age)
);
CREATE TABLE IF NOT EXISTS property.venue_program_session (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  program_id  uuid NOT NULL REFERENCES property.venue_program(id) ON DELETE CASCADE,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL,
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_venue_program_session ON property.venue_program_session (program_id, starts_at);

CREATE TABLE IF NOT EXISTS property.venue_participant (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id    uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  first_name     text NOT NULL,
  last_name      text NOT NULL,
  date_of_birth  date NOT NULL,
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_venue_participant_customer ON property.venue_participant (customer_id);

CREATE TABLE IF NOT EXISTS property.venue_program_registration (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  program_id       uuid NOT NULL REFERENCES property.venue_program(id) ON DELETE CASCADE,
  participant_id   uuid NOT NULL REFERENCES property.venue_participant(id) ON DELETE CASCADE,
  customer_id      uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  status           text NOT NULL CHECK (status IN ('registered','waitlisted','offered','cancelled','lapsed','declined')),
  waitlisted_at    timestamptz,
  offered_at       timestamptz,
  offer_expires_at timestamptz,
  accepted_at      timestamptz,
  cancelled_at     timestamptz,
  fee_invoice_id   uuid,
  was_waitlisted   boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_venue_program_registration ON property.venue_program_registration (program_id, status, waitlisted_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_venue_program_registration_live ON property.venue_program_registration (program_id, participant_id) WHERE status IN ('registered','waitlisted','offered');

CREATE TABLE IF NOT EXISTS property.venue_program_attendance (
  registration_id uuid NOT NULL REFERENCES property.venue_program_registration(id) ON DELETE CASCADE,
  session_id      uuid NOT NULL REFERENCES property.venue_program_session(id) ON DELETE CASCADE,
  present         boolean NOT NULL,
  marked_by       uuid,
  marked_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (registration_id, session_id)
);

CREATE TABLE IF NOT EXISTS property.venue_program_offer (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id  uuid NOT NULL REFERENCES property.venue_program_registration(id) ON DELETE CASCADE,
  offered_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  outcome          text CHECK (outcome IN ('accepted','declined','lapsed')),
  outcome_at       timestamptz
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['venue_program','venue_program_session','venue_participant','venue_program_registration','venue_program_attendance','venue_program_offer'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
