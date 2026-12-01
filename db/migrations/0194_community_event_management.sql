-- =============================================================================
-- 0194_community_event_management.sql — Community Engagement: event types,
-- attendees, invitations & RSVP, and the reminder automation.
--
-- Builds on 0145 (the stakeholder CRM) and 0176 (the events calendar). Nothing
-- here replaces what is already there: events, their default audience and the
-- reminder engine all keep working exactly as before.
--
-- What it adds:
--   • community_event_type — a real, council-configurable catalogue replacing the
--     hard-coded category CHECK. Every other type catalogue in this product is
--     configurable and this one had no business being different.
--   • community_event_attendee — who is coming, in the three shapes a council
--     actually has: a stakeholder CONTACT, a resident CUSTOMER, or an AD-HOC
--     person typed in for this event only (a visiting MP with no record here).
--   • community_event_invitation — the per-recipient delivery record for every
--     invitation, reminder and group notification sent about an event, with the
--     address it actually went to captured at send time.
--   • community_event_export — who exported an attendee list and when. An
--     attendee list is personal information leaving the system; that should
--     leave a mark.
--   • auto_send / repeat_months on community_reminder, and last_verified_at /
--     verify_token on community_organisation, so the "please review your
--     details" prompt can run itself and can reach ORGANISATIONS, not only the
--     individuals it has always been limited to.
--
-- Per-council (schema `property`), audited, idempotent.
-- =============================================================================

-- =============================================================================
-- 1. EVENT TYPES — the catalogue that replaces the CHECK constraint
-- =============================================================================
-- The old model put the seven permitted values in
-- `community_event_category_chk`. That made "add an Awards Night type" a
-- database migration, which for a council means a support call and a release.
-- Every other catalogue in this product (service request types, permit types,
-- councillor request types, notification categories) is a table a council
-- administers for itself, and there is no reason events should be the exception.
CREATE TABLE IF NOT EXISTS property.community_event_type (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        citext UNIQUE NOT NULL,   -- stable machine key; also the value kept in community_event.category
  name        text NOT NULL,            -- what staff see and may rename freely
  description text,
  colour      text,                     -- the calendar chip colour, so a council can colour its own calendar
  sort_order  int NOT NULL DEFAULT 100,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- The seven values that used to live in the CHECK, migrated across so that not
-- one existing event is stranded. Done HERE rather than in a seed on purpose:
-- an upgrade may already hold events whose category must resolve to a row the
-- moment the column below is backfilled, and seeds run after every migration.
-- Colours match what apps/web hard-coded for these categories, so an upgraded
-- calendar looks identical the moment it comes back up.
INSERT INTO property.community_event_type (code, name, description, colour, sort_order)
SELECT v.code, v.name, v.description, v.colour, v.sort_order
FROM (VALUES
  ('meeting',      'Meeting',      'A committee, panel or council meeting.',                       '#3b5bdb', 10),
  ('workshop',     'Workshop',     'A hands-on session or forum with community participants.',     '#0b7285', 20),
  ('consultation', 'Consultation', 'A drop-in or listening session on a proposal.',                '#7048e8', 30),
  ('briefing',     'Briefing',     'An information session — grants, programs, changes.',          '#985b00', 40),
  ('celebration',  'Celebration',  'An awards night, thank-you evening or civic celebration.',     '#c2255c', 50),
  ('market',       'Market',       'A market day or community fair.',                              '#267936', 60),
  ('other',        'Other',        'Anything that does not fit the categories above.',             '#495057', 99)
) AS v(code, name, description, colour, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM property.community_event_type t WHERE t.code = v.code::citext);

-- =============================================================================
-- 2. community_event — point at the catalogue, keep `category` working
-- =============================================================================
ALTER TABLE property.community_event
  ADD COLUMN IF NOT EXISTS event_type_id uuid REFERENCES property.community_event_type(id) ON DELETE RESTRICT,
  -- How many places there are. Reported against the RSVP count; deliberately NOT
  -- enforced — see CommunityService.setRsvp for why a council does not want an
  -- officer's phone RSVP refused by software.
  ADD COLUMN IF NOT EXISTS capacity int,
  ADD COLUMN IF NOT EXISTS rsvp_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rsvp_due_date date;

-- The CHECK has to go, or a council-created type code would be rejected by the
-- database the moment somebody used it. The FK above plus the trigger below are
-- what keep `category` honest now.
ALTER TABLE property.community_event DROP CONSTRAINT IF EXISTS community_event_category_chk;

UPDATE property.community_event e
   SET event_type_id = t.id
  FROM property.community_event_type t
 WHERE e.event_type_id IS NULL AND t.code = e.category::citext;

-- Any event whose category is not one of the seven (there should be none, the
-- CHECK saw to that — but an upgrade is not the place to assume) gets a type
-- created for it rather than being silently left without one. Data is never
-- stranded; at worst a council finds a type it did not expect and renames it.
INSERT INTO property.community_event_type (code, name, description, colour, sort_order)
SELECT DISTINCT e.category::citext, initcap(replace(e.category, '_', ' ')),
       'Created automatically when the event catalogue replaced the fixed category list.', '#495057', 200
  FROM property.community_event e
 WHERE e.event_type_id IS NULL AND e.category IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM property.community_event_type t WHERE t.code = e.category::citext);
UPDATE property.community_event e
   SET event_type_id = t.id
  FROM property.community_event_type t
 WHERE e.event_type_id IS NULL AND t.code = e.category::citext;

/*
 * WHY A TRIGGER AND NOT "JUST SET BOTH IN THE SERVICE".
 *
 * `category` stays as the text code, and it stays because dropping it would
 * break the calendar filter, the reminder messages, the demo seed and every
 * query anyone has written against this table since 0176. The two columns
 * therefore have to agree, always — and the one place that CANNOT be relied on
 * to keep them in step is the service, because rows arrive here from places the
 * service never sees: db/seed/0075 inserts six demo events with a `category` and
 * no type id, and MIGRATIONS RUN BEFORE SEEDS, so a backfill in this file cannot
 * reach them. That trap has caught this codebase five times.
 *
 * So the database keeps them in agreement:
 *   • a caller that sets event_type_id gets `category` rewritten to its code;
 *   • a caller that sets only `category` (the seed, and any pre-0194 code) gets
 *     event_type_id resolved from it;
 *   • an UPDATE that changes `category` and leaves event_type_id alone is read
 *     as "the caller meant the category", and the type follows the category
 *     rather than the other way round — otherwise an old caller changing the
 *     category would have its change silently reverted.
 */
CREATE OR REPLACE FUNCTION property.community_event_sync_type() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_code text; v_id uuid;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.category IS DISTINCT FROM OLD.category
     AND NEW.event_type_id IS NOT DISTINCT FROM OLD.event_type_id THEN
    SELECT id INTO v_id FROM property.community_event_type WHERE code = NEW.category::citext;
    IF v_id IS NOT NULL THEN NEW.event_type_id := v_id; END IF;
  ELSIF NEW.event_type_id IS NOT NULL THEN
    SELECT code::text INTO v_code FROM property.community_event_type WHERE id = NEW.event_type_id;
    IF v_code IS NOT NULL THEN NEW.category := v_code; END IF;
  ELSIF NEW.category IS NOT NULL THEN
    SELECT id INTO v_id FROM property.community_event_type WHERE code = NEW.category::citext;
    IF v_id IS NOT NULL THEN NEW.event_type_id := v_id; END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_comm_event_sync_type ON property.community_event;
CREATE TRIGGER trg_comm_event_sync_type
  BEFORE INSERT OR UPDATE ON property.community_event
  FOR EACH ROW EXECUTE FUNCTION property.community_event_sync_type();

CREATE INDEX IF NOT EXISTS idx_comm_event_type ON property.community_event (event_type_id);

-- =============================================================================
-- 3. ATTENDEES — three kinds of person, one list
-- =============================================================================
/*
 * An attendee is one of exactly three things, and the CHECK below is what makes
 * that a fact rather than an intention:
 *
 *   contact_id   a stakeholder on the community register (the usual case)
 *   customer_id  a RESIDENT — the same person the rest of the ERP knows
 *   person_*     an AD-HOC guest with no record anywhere: a visiting MP, a
 *                speaker from another council, an organisation's front desk
 *
 * WHY NO SNAPSHOT OF NAME/EMAIL FOR THE FIRST TWO. Every read resolves a linked
 * attendee's name, email and phone LIVE from their own record. A copy taken at
 * invite time is a second, silently-wrong version of somebody's contact details:
 * they change their email, the register is updated, and the door list still has
 * last year's address on it. The one place a snapshot IS taken is
 * community_event_invitation.to_address — because that is the record of where a
 * message actually went, and it must survive a later change of address. This is
 * the same split the notification module makes, for the same reason.
 */
CREATE TABLE IF NOT EXISTS property.community_event_attendee (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          uuid NOT NULL REFERENCES property.community_event(id) ON DELETE CASCADE,

  contact_id        uuid REFERENCES property.community_contact(id) ON DELETE CASCADE,
  customer_id       uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  -- Ad-hoc guest. person_name is also what a de-identified attendee row is left
  -- with after a privacy erasure — see erasure.plan.ts.
  person_name         text,
  person_email        text,
  person_phone        text,
  person_organisation text,

  -- The organisation this person is here FOR. Usually the one on their own
  -- record, but not always — a contact can attend on behalf of a committee they
  -- chair rather than the employer their register entry names — so it is stored
  -- rather than derived, and falls back to the linked record when not set.
  organisation_id   uuid REFERENCES property.community_organisation(id) ON DELETE SET NULL,
  role              text NOT NULL DEFAULT 'attendee',   -- attendee | speaker | guest | staff | observer

  invited_at        timestamptz,
  rsvp_status       text NOT NULL DEFAULT 'not_invited', -- not_invited | invited | accepted | declined | tentative
  rsvp_at           timestamptz,
  rsvp_source       text,                                -- link | staff | import
  rsvp_note         text,
  rsvp_guests       int NOT NULL DEFAULT 0,
  attended          boolean,                             -- NULL = not marked either way

  /*
   * The RSVP link's revocation handle.
   *
   * The link in an invitation is a signed ticket (HMAC, expiring, single
   * purpose) and this nonce is part of what is signed. Keeping it here rather
   * than storing the token means three things at once: the database never holds
   * a usable link; removing an attendee (which clears the nonce) kills every
   * outstanding link for that person immediately rather than at expiry; and a
   * reminder can re-send the SAME working link, so opening the original
   * invitation still works.
   */
  rsvp_token_nonce  uuid,

  notes             text,                                -- internal officer notes; never exported
  created_by        uuid,
  updated_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT community_event_attendee_kind_chk
    CHECK (num_nonnulls(contact_id, customer_id, person_name) = 1),
  CONSTRAINT community_event_attendee_rsvp_chk
    CHECK (rsvp_status IN ('not_invited','invited','accepted','declined','tentative')),
  CONSTRAINT community_event_attendee_role_chk
    CHECK (role IN ('attendee','speaker','guest','staff','observer')),
  CONSTRAINT community_event_attendee_guests_chk
    CHECK (rsvp_guests >= 0 AND rsvp_guests <= 50)
);
CREATE INDEX IF NOT EXISTS idx_comm_att_event    ON property.community_event_attendee (event_id);
CREATE INDEX IF NOT EXISTS idx_comm_att_contact  ON property.community_event_attendee (contact_id);
CREATE INDEX IF NOT EXISTS idx_comm_att_customer ON property.community_event_attendee (customer_id);
CREATE INDEX IF NOT EXISTS idx_comm_att_org      ON property.community_event_attendee (organisation_id);

-- Nobody appears on one list twice. THREE PARTIAL indexes rather than one
-- composite UNIQUE: in PostgreSQL a NULL does not collide with itself inside a
-- composite unique key, so `UNIQUE (event_id, contact_id, customer_id)` would
-- happily accept the same contact a hundred times over. The notification
-- preference table learned this the same way.
CREATE UNIQUE INDEX IF NOT EXISTS uq_comm_att_contact
  ON property.community_event_attendee (event_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_comm_att_customer
  ON property.community_event_attendee (event_id, customer_id) WHERE customer_id IS NOT NULL;
-- Ad-hoc guests are deduplicated on the email address, which is the only thing
-- about them that is reliably the same person twice. Two ad-hoc guests with no
-- email at all are left alone: "the Mayor's driver" is not a duplicate of
-- "the caterer" and the database has no way to know which it is looking at.
CREATE UNIQUE INDEX IF NOT EXISTS uq_comm_att_adhoc_email
  ON property.community_event_attendee (event_id, lower(person_email))
  WHERE person_email IS NOT NULL AND contact_id IS NULL AND customer_id IS NULL;

-- =============================================================================
-- 4. INVITATIONS & NOTIFICATIONS — the per-recipient delivery record
-- =============================================================================
/*
 * One row per person per send. The notification module's first rule applies
 * here word for word: THE DELIVERY IS WHAT IS STORED. Working out after the
 * fact who "would have been" invited is wrong twice over — somebody removed
 * from the list on Tuesday would vanish from Monday's invitation, and staff
 * could never answer "who did we invite?", which is the first question asked
 * about any event that goes wrong.
 *
 * `batch_id` groups one action ("invite these eleven", "notify the whole
 * group"). Subject and body are stored per ROW even though they are identical
 * within a batch, because what matters is what THIS person was told — and each
 * body genuinely differs anyway, since each carries that person's own RSVP link.
 *
 * `notification_message_id` is the join to the resident notification system: an
 * attendee who is a resident with an app account also gets the in-app copy
 * through NotificationsService, under the same consent and with the same
 * delivery record as every other council notice. That is the existing system
 * being used, not a second one being built beside it.
 */
CREATE TABLE IF NOT EXISTS property.community_event_invitation (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES property.community_event(id) ON DELETE CASCADE,
  attendee_id   uuid REFERENCES property.community_event_attendee(id) ON DELETE CASCADE,
  batch_id      uuid NOT NULL,
  purpose       text NOT NULL DEFAULT 'invitation',  -- invitation | notification | reminder
  channel       text NOT NULL DEFAULT 'email',       -- email | sms | inapp
  subject       text,
  body          text,
  to_address    text,                                -- SNAPSHOT: where it actually went
  status        text NOT NULL DEFAULT 'queued',      -- queued | sent | skipped | failed
  skip_reason   text,
  error         text,
  sent_at       timestamptz,
  notification_message_id uuid REFERENCES property.notification_message(id) ON DELETE SET NULL,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_event_invitation_channel_chk CHECK (channel IN ('email','sms','inapp')),
  CONSTRAINT community_event_invitation_status_chk  CHECK (status IN ('queued','sent','skipped','failed')),
  CONSTRAINT community_event_invitation_purpose_chk CHECK (purpose IN ('invitation','notification','reminder'))
);
CREATE INDEX IF NOT EXISTS idx_comm_inv_event    ON property.community_event_invitation (event_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_comm_inv_attendee ON property.community_event_invitation (attendee_id);
CREATE INDEX IF NOT EXISTS idx_comm_inv_batch    ON property.community_event_invitation (batch_id);

-- =============================================================================
-- 5. EXPORT LOG — personal information leaving the system leaves a mark
-- =============================================================================
/*
 * An attendee export is a spreadsheet of names, organisations, email addresses
 * and phone numbers walking out of the building on somebody's laptop. It is one
 * of the few acts in this module that a privacy officer would want to be able to
 * reconstruct afterwards, and nothing else records it: the export is a GET, so
 * no audit trigger fires and no row changes.
 *
 * The log deliberately holds NO attendee data — a count, the columns included,
 * who asked and when. A log of who exported personal information should not
 * itself be a second copy of that personal information.
 */
CREATE TABLE IF NOT EXISTS property.community_event_export (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES property.community_event(id) ON DELETE CASCADE,
  row_count   int NOT NULL DEFAULT 0,
  columns     text[] NOT NULL DEFAULT '{}',
  exported_by uuid,
  exported_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comm_export_event ON property.community_event_export (event_id, exported_at DESC);

-- =============================================================================
-- 6. REMINDERS — automation, and organisations
-- =============================================================================
-- `auto_send` is opt-in and defaults to FALSE for every existing reminder. A
-- council that has been running these by hand must not upgrade and discover the
-- software has started emailing its stakeholders on its own.
ALTER TABLE property.community_reminder
  ADD COLUMN IF NOT EXISTS auto_send boolean NOT NULL DEFAULT false,
  -- Only meaningful for kind='update_details', which has no due date: how often
  -- to ask again. The audience for that kind is narrowed to people whose details
  -- are actually stale, so repeating it never pesters somebody who has already
  -- confirmed.
  ADD COLUMN IF NOT EXISTS repeat_months int;

-- The "please review your details" prompt has only ever been able to reach
-- individuals, because only community_contact carried the "when did they last
-- confirm?" clock. The owner asked for individuals AND organisations, and an
-- organisation's details (its address, its office email, who runs it) go stale
-- faster than a person's.
ALTER TABLE property.community_organisation
  ADD COLUMN IF NOT EXISTS last_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS verify_token uuid DEFAULT gen_random_uuid();
UPDATE property.community_organisation SET verify_token = gen_random_uuid() WHERE verify_token IS NULL;

-- =============================================================================
-- 7. Timestamps + audit
-- =============================================================================
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_comm_event_type_ts') THEN
    CREATE TRIGGER trg_comm_event_type_ts BEFORE INSERT OR UPDATE ON property.community_event_type
      FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_comm_attendee_ts') THEN
    CREATE TRIGGER trg_comm_attendee_ts BEFORE INSERT OR UPDATE ON property.community_event_attendee
      FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
  -- The attendee list is personal information and the RSVP is a record of what
  -- somebody said. Both are audited; the invitation table is not, because every
  -- row of it is already an immutable record of one send.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_audit_comm_attendee') THEN
    CREATE TRIGGER trg_audit_comm_attendee AFTER INSERT OR UPDATE OR DELETE ON property.community_event_attendee
      FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_audit_comm_event_type') THEN
    CREATE TRIGGER trg_audit_comm_event_type AFTER INSERT OR UPDATE OR DELETE ON property.community_event_type
      FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
END $$;
