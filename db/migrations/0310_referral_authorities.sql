-- =============================================================================
-- 0310_referral_authorities.sql — the other authorities that own things inside
-- the council's area, and what the council does with a report that is theirs.
--
-- =============================================================================
-- WHAT THIS IS, AND WHAT IT IS CAREFUL NOT TO BE
-- =============================================================================
-- There is a well-known app whose entire job is to decide WHICH of eight hundred
-- and fifty organisations should receive a report, and it needs a national
-- directory, boundary data and reassignment between organisations to do it.
--
-- THIS IS NOT THAT, and the difference is the point. LGERP is one council's ERP.
-- It has no business holding a national directory, it cannot know where the
-- boundary between two water authorities runs, and it has no relationship with
-- Sydney Water through which to hand anything over.
--
-- What a council DOES have is knowledge. The customer service desk knows that a
-- water main in their area is Sydney Water and a streetlight on a State road is
-- Transport for NSW, because they deal with them every week. Today that
-- knowledge lives in officers' heads and on a laminated sheet behind the
-- counter, and the resident who reports a water main in the app is told to
-- "phone the council" — which is the one thing that will not help them.
--
-- So this is a REFERENCE REGISTER THE COUNCIL MAINTAINS. Its three jobs:
--
--   1. Write down the authorities that own things here, with how a resident
--      reaches them, including the after-hours number, which is the one that
--      matters for a burst main at two in the morning.
--   2. Point the council's OWN request types at them, which is what makes this
--      work with no boundary data at all. The council already classifies "Water
--      main leak" as something it does not take; that type now names who does.
--   3. Record that a request was REFERRED, so the council's own history says
--      where it went.
--
-- =============================================================================
-- MANY AUTHORITIES PER TYPE, WITH THE CONDITION IN WORDS
-- =============================================================================
-- A streetlight is the council's on a local road and Transport for NSW's on a
-- State road. A rules engine for that would need the road hierarchy, the
-- resident's exact position and a correct answer for every edge, and it would
-- confidently send somebody to the wrong organisation.
--
-- So `sr_type_referral` allows SEVERAL authorities against one type, each with
-- an `applies_when` sentence the council writes itself: "if the light is on a
-- State road or a motorway". The resident is shown the choices and the
-- distinguishing condition, and picks — which is exactly what the customer
-- service officer does on the phone today, and is honest about the fact that
-- this system cannot tell.
--
-- =============================================================================
-- A REFERRAL IS RECORDED, NEVER SILENTLY FORWARDED
-- =============================================================================
-- `referral_method` has no value meaning "transmitted". It cannot: there is no
-- integration with any of these organisations, and there is not going to be one
-- in this table.
--
-- The four values are things a PERSON DID — the resident was given the details,
-- an officer rang them, an officer emailed them, an officer lodged it on their
-- portal — because that is the whole truth of what happens. A button that
-- implied a report had been handed over while nothing left the building would be
-- worse than no button at all: the council would believe it was dealt with, the
-- authority would never hear about it, and the burst main would still be running
-- in the morning.
--
-- Idempotent and council-agnostic.
-- =============================================================================

-- --- The authorities ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.external_authority (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           citext UNIQUE NOT NULL,
  name           text NOT NULL,
  /* WHAT THEY OWN, in the council's own words, and shown to a resident. "Water
     mains, sewer mains and water meters" is what tells somebody they have come
     to the right place; "Water authority" is not. */
  responsibility text,
  phone          text,
  /* The number that matters at two in the morning, and the reason this is its
     own column rather than a line inside `phone`: a resident standing in front
     of a burst main needs the one that is answered now, and an app that prints
     a business-hours number at 2am has failed at the only moment it was needed. */
  after_hours_phone text,
  website        text,
  /* Their own reporting page, where they have one. A link is better than a phone
     number for everything that is not an emergency, and worse for everything
     that is, which is why both are here and the screen shows both. */
  report_url     text,
  email          text,
  /* Internal only. The account manager, the agreed response times, the fact that
     their after-hours number changed in March. Never shown to a resident. */
  notes          text,
  /* Whether this authority serves THIS council's area. Seeded reference data
     covers the whole state, and a council in the New England does not deal with
     Sydney Water. Switching one off is how a council says so without having to
     delete reference data it may want back after a boundary change. */
  is_active      boolean NOT NULL DEFAULT true,
  seq            integer NOT NULL DEFAULT 100,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_external_authority_active
  ON property.external_authority (is_active, seq, name);

DROP TRIGGER IF EXISTS trg_external_authority_ts ON property.external_authority;
CREATE TRIGGER trg_external_authority_ts BEFORE INSERT OR UPDATE ON property.external_authority
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON TABLE property.external_authority IS
  'The other organisations that own things inside this council''s area, as THIS council records them. Not a national directory and not a routing table: there is no integration with any of them, and a referral is something a person did, recorded afterwards.';

-- --- Which of them a request type belongs to ---------------------------------
CREATE TABLE IF NOT EXISTS property.sr_type_referral (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type_id      uuid NOT NULL REFERENCES property.sr_request_type(id) ON DELETE CASCADE,
  authority_id uuid NOT NULL REFERENCES property.external_authority(id) ON DELETE CASCADE,
  /* WHEN this one applies, in the council's own words, and shown to the resident
     so that THEY can tell which it is. Null means "always, for this type".

     This column is the alternative to a rules engine, and it is the better
     answer. A streetlight is the council's on a local road and Transport for
     NSW's on a State road; deciding that from a free-text location would need
     the road hierarchy and would still be confidently wrong at the edges. A
     sentence the resident can read ("if the light is on a State road or a
     motorway") is what the customer service officer says on the phone today. */
  applies_when text,
  seq          integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (type_id, authority_id)
);
CREATE INDEX IF NOT EXISTS idx_sr_type_referral_type ON property.sr_type_referral (type_id, seq);

DROP TRIGGER IF EXISTS trg_sr_type_referral_ts ON property.sr_type_referral;
CREATE TRIGGER trg_sr_type_referral_ts BEFORE INSERT OR UPDATE ON property.sr_type_referral
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- --- Letting a resident FIND a type the council does not take ---------------
/* THE GAP THIS CLOSES IS THE WHOLE POINT, so it gets said at length.
 *
 * A type the council does not take online is `is_public = false`, which keeps it
 * out of the resident's dropdown entirely. The AI classifier can still detect it
 * from a description and say something, but a resident who scrolls the list
 * looking for "Water main leak" finds NOTHING — and concludes that the council
 * does not deal with it and that the app is no use.
 *
 * That is exactly backwards. The resident has a real problem and there is a real
 * answer; the council simply is not the one who fixes it. So a type can now be
 * SHOWN IN THE LIST WITHOUT BEING LODGEABLE: choosing it does not open a form,
 * it says who looks after this and how to reach them.
 *
 * Deliberately a third state rather than making every non-public type visible.
 * The non-public half of a council's catalogue also holds its confidential
 * complaint types — Asbestos Complaint, Illegal Building Work, Dog Attack — and
 * publishing that list would enumerate the council's confidential intake
 * categories to anybody with the app. A council opts a type into this one at a
 * time, which is the same shape as every other switch in this product.
 */
ALTER TABLE property.sr_request_type
  ADD COLUMN IF NOT EXISTS show_as_referral boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN property.sr_request_type.show_as_referral IS
  'Show this type in the resident app even though it cannot be lodged, so that choosing it tells them which other authority looks after it. Opted in one type at a time on purpose: the non-public catalogue also holds the council''s confidential complaint types, and publishing the whole list would enumerate them.';

-- --- The referral, on the request -------------------------------------------
ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS referred_authority_id uuid REFERENCES property.external_authority(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS referred_at           timestamptz,
  ADD COLUMN IF NOT EXISTS referred_by           uuid REFERENCES platform.app_user(id),
  /* What the officer wants the record to say. Visible to the resident, because
     "Sydney Water job 4471, they are attending Thursday" is the single most
     useful thing the council can tell somebody whose problem it cannot fix. */
  ADD COLUMN IF NOT EXISTS referral_note         text,
  ADD COLUMN IF NOT EXISTS referral_method       text;

/* THE CLOSED LIST, AND WHAT IS NOT IN IT.
 *
 * Four values, every one of them a thing a PERSON DID. There is deliberately no
 * 'forwarded', 'transmitted' or 'sent' — this product has no integration with
 * any of these organisations and will not have one in this table.
 *
 * The omission is the safety property. A status meaning "handed over" on a
 * system that handed nothing over would leave the council believing a job was
 * dealt with, the authority never hearing about it, and the burst main still
 * running in the morning. */
ALTER TABLE property.service_request DROP CONSTRAINT IF EXISTS service_request_referral_method_chk;
ALTER TABLE property.service_request
  ADD CONSTRAINT service_request_referral_method_chk
  CHECK (referral_method IS NULL OR referral_method IN ('told_resident','phoned','emailed','their_portal'));

-- A referral is an authority AND a moment. One without the other is a half-
-- written record, and the half that goes missing is always the date.
ALTER TABLE property.service_request DROP CONSTRAINT IF EXISTS service_request_referral_pair_chk;
ALTER TABLE property.service_request
  ADD CONSTRAINT service_request_referral_pair_chk
  CHECK ((referred_authority_id IS NULL) = (referred_at IS NULL));

CREATE INDEX IF NOT EXISTS idx_service_request_referred
  ON property.service_request (referred_authority_id, referred_at DESC)
  WHERE referred_authority_id IS NOT NULL;

COMMENT ON COLUMN property.service_request.referral_method IS
  'How the other authority came to know, and every value is something a person did: the resident was given the details, an officer rang them, emailed them, or lodged it on their portal. There is no value meaning "forwarded", because nothing is forwarded.';
