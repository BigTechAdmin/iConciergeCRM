-- =============================================================================
-- 0311_referral_send.sql — sending a service request ON to another authority,
-- and the record of exactly what was disclosed in doing it.
--
-- =============================================================================
-- WHAT CHANGED SINCE 0310, AND WHY IT IS A DIFFERENT THING
-- =============================================================================
-- 0310 built a register of the other authorities and a REFERRAL that was
-- recorded rather than transmitted, and the omission was deliberate and stated
-- at length: `referral_method` had no value meaning "forwarded", because nothing
-- was forwarded and a status implying otherwise would leave a council believing
-- a job was dealt with while the burst main ran all night.
--
-- A council may actually want to SEND the request on. That is not the same ask
-- as the one 0310 declined, and the difference is the whole of this migration:
--
--   THE THING STILL DECLINED is an integration. There is no API into Sydney
--   Water, no exchange of job numbers, no state machine spanning two
--   organisations, no report "reassigned" from one council to another. LGERP is
--   one council's system and it stays one council's system.
--
--   THE THING NOW BUILT is the mechanism a council already uses for this every
--   day: an EMAIL to that authority's own lodgement mailbox, composed from the
--   request, sent through the council's own mail server with the council's own
--   letterhead, and kept.
--
-- So a fifth method value arrives, and it means something the other four do not:
-- `system_emailed` says THIS SYSTEM SENT IT AND HERE IS THE COPY. The existing
-- `emailed` still means an officer emailed them out of their own Outlook. The
-- two must not be conflated, which is why they are separate values rather than
-- one.
--
-- CRUCIALLY, `system_emailed` IS NOT SETTABLE BY HAND. The refer dialog offers
-- the original four; this one is written only by the send path, after an email
-- has actually left the building, and the service refuses it from the manual
-- route. That is what keeps the value honest: it cannot be true unless something
-- really went.
--
-- =============================================================================
-- WHY THE SEND IS ITS OWN TABLE AND NOT THREE MORE COLUMNS
-- =============================================================================
-- Three reasons, in increasing order of weight.
--
--   1. A request can be sent more than once. A chase-up a fortnight later is a
--      second send, and "when did we last chase Hunter Water about this" is a
--      question the council will ask.
--   2. A request can be sent to more than one authority over its life, because
--      the first one can be the wrong one. The record has to hold both, not
--      replace the first with the second.
--   3. THE ONE THAT DECIDES IT: a send is a DISCLOSURE OF PERSONAL INFORMATION
--      TO A THIRD PARTY, and what was disclosed differs from send to send. The
--      question this table exists to answer is "what did this council tell
--      Sydney Water about this person, and when", and that is a question about
--      one send rather than about the request. Columns on service_request could
--      only ever hold the most recent answer.
--
-- =============================================================================
-- WHAT IS DISCLOSED IS OFF BY DEFAULT, AND RECORDED WHEN IT IS NOT
-- =============================================================================
-- The email always carries what the authority needs to act: the council's own
-- reference, the kind of problem, the description, WHERE IT IS, and when it was
-- reported. The location of a burst main is not personal information and
-- withholding it would make the whole thing pointless.
--
-- The REPORTER'S identity is a different matter. Their name, their contact
-- details, and the answers they gave to the council's own intake questions are
-- each a separate tick, each off unless the officer turns it on, and each
-- recorded on the row as having been included. Three reasons the default runs
-- that way:
--
--   • The authority does not need it. "A water main is leaking across the
--     footpath at 12 Kentucky Street" is an actionable report. Who noticed it is
--     not part of the job.
--   • Disclosure to a third party is a decision a person should make
--     deliberately, under the council's own privacy obligations, rather than
--     something that happens because a template had a field in it.
--   • It is the same rule this product already enforces between residents: a
--     duplicate report never reveals the other reporter's name. It would be
--     strange to withhold that from a neighbour and hand it to an outside
--     organisation without anybody choosing to.
--
-- The photographs are the opposite default and the reason is worth stating:
-- they are usually the point of sending, and a picture of a damaged pit lid is
-- worth more than any description of one. They are attached by default, listed
-- individually so any can be removed, with the warning that a photograph can
-- show a person, a house or a number plate.
--
-- Idempotent and council-agnostic.
-- =============================================================================

-- --- The fifth method value --------------------------------------------------
/* REPLACED rather than added to, because the constraint is the definitive
   statement of what the column may hold and a second constraint beside the
   first would make that statement in two places. */
ALTER TABLE property.service_request DROP CONSTRAINT IF EXISTS service_request_referral_method_chk;
ALTER TABLE property.service_request
  ADD CONSTRAINT service_request_referral_method_chk
  CHECK (referral_method IS NULL OR referral_method IN
    ('told_resident', 'phoned', 'emailed', 'their_portal', 'system_emailed'));

COMMENT ON COLUMN property.service_request.referral_method IS
  'How the other authority came to know. Four of the five are things a PERSON did: the resident was given the details, an officer rang them, an officer emailed them from their own mailbox, or an officer lodged it on their portal. The fifth, system_emailed, means THIS SYSTEM sent the request on by email and the copy is in property.sr_referral_send. It is written only by the send path, never offered on the refer dialog, so it cannot be true unless something really left the building.';

-- --- One row per send, and per disclosure ------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_referral_send (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id   uuid NOT NULL REFERENCES property.service_request(id) ON DELETE CASCADE,
  /* ON DELETE RESTRICT, not SET NULL, and not CASCADE. The row's whole purpose
     is to answer "who did we tell", and an authority deleted out from under it
     would leave a disclosure record naming nobody. The service refuses to delete
     an authority anything was referred to and says to switch it off instead;
     this is the database saying the same thing. */
  authority_id uuid NOT NULL REFERENCES property.external_authority(id) ON DELETE RESTRICT,

  /* WHAT WAS SENT, kept verbatim rather than rebuilt from a template later. A
     template that has since been edited would reconstruct a different email
     from the one the authority received, and this row is evidence of what was
     actually disclosed. */
  to_email     text NOT NULL,
  subject      text NOT NULL,
  body_text    text NOT NULL,

  /* WHAT WAS DISCLOSED, as three facts rather than as prose, so the question
     "which of our referrals named the reporter" is a query rather than a read
     of four hundred email bodies. */
  included_reporter_name    boolean NOT NULL DEFAULT false,
  included_reporter_contact boolean NOT NULL DEFAULT false,
  /* THE ANSWERS TO THE COUNCIL'S OWN QUESTIONS, which are their own disclosure
     rather than part of the description. A council's intake questions are
     whatever that council wrote, and "who did you speak to", "your contact
     number on site" and "the name of the business" are all real examples of
     fields a council has configured. So they are a tick of their own, and even
     when ticked only the fields the council already marks as shown publicly go
     in: a question a council keeps off the resident's own screen is not one to
     send to an outside organisation. */
  included_intake_answers   boolean NOT NULL DEFAULT false,
  photo_count               integer NOT NULL DEFAULT 0,

  /* HOW IT WENT. A send can be refused by the outbound gate (a test environment
     never emails a real organisation), refused because the council has not
     configured email at all, or fail at the mail server. All three are recorded,
     because a council that believes it sent something it did not is in exactly
     the position this whole feature exists to avoid. */
  outcome        text NOT NULL,
  outcome_reason text,
  /* The archive id of the message as sent, where there is one, so an officer can
     open the email the authority actually received rather than a transcript. */
  sent_message_id uuid,

  sent_at      timestamptz NOT NULL DEFAULT now(),
  sent_by      uuid REFERENCES platform.app_user(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT sr_referral_send_outcome_chk
    CHECK (outcome IN ('sent', 'withheld', 'failed')),
  /* A send that did not happen has no message to open, and one that did should
     not claim to be an attempt. Kept as a constraint rather than a convention
     because the screen branches on it. */
  CONSTRAINT sr_referral_send_message_chk
    CHECK (outcome = 'sent' OR sent_message_id IS NULL)
);

CREATE INDEX IF NOT EXISTS idx_sr_referral_send_request
  ON property.sr_referral_send (request_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_sr_referral_send_authority
  ON property.sr_referral_send (authority_id, sent_at DESC);
/* The privacy question, indexed: "which referrals named a resident". Partial, so
   it covers the few rows where the answer is yes rather than the many where it
   is no. */
CREATE INDEX IF NOT EXISTS idx_sr_referral_send_identified
  ON property.sr_referral_send (sent_at DESC)
  WHERE included_reporter_name OR included_reporter_contact OR included_intake_answers;

DROP TRIGGER IF EXISTS trg_sr_referral_send_ts ON property.sr_referral_send;
CREATE TRIGGER trg_sr_referral_send_ts BEFORE INSERT OR UPDATE ON property.sr_referral_send
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON TABLE property.sr_referral_send IS
  'One row per time this council emailed a service request on to another authority, holding the email verbatim and, separately, which of the reporter''s personal details were disclosed in it. The row survives a resident erasure with its text swept: the council''s record THAT it made a disclosure is an accountability record, and the reporter''s name inside the body is not.';

COMMENT ON COLUMN property.sr_referral_send.body_text IS
  'The email as sent, kept verbatim rather than rebuilt from the template later. A template that has since been edited would reconstruct a different email from the one the authority received, and this column is evidence of what was actually disclosed.';

-- --- Which mapped authorities can actually be sent to ------------------------
/* A council that has pointed a request type at an authority with no email
   address will find out at the moment an officer tries to send, which is the
   wrong moment. The register screen reads this so it can say so beforehand.
   A view rather than a column, because the answer is derived and a column would
   be a second copy of it that could disagree. */
CREATE OR REPLACE VIEW property.sr_referral_sendable AS
  SELECT a.id            AS authority_id,
         a.code,
         a.name,
         a.is_active,
         (a.email IS NOT NULL AND a.email <> '') AS can_email,
         (SELECT count(*)::int FROM property.sr_type_referral r WHERE r.authority_id = a.id) AS mapped_types
    FROM property.external_authority a;

COMMENT ON VIEW property.sr_referral_sendable IS
  'Whether each authority in the register can be emailed a request, and how many request types point at it. Read by the Other Authorities screen so a council learns that it has mapped a type to an authority with no address BEFORE an officer tries to send to it.';
