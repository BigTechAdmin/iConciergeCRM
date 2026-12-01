-- =============================================================================
-- 0325_resident_property_links.sql. A RESIDENT LINKS THEIR OWN PROPERTY AND USES
-- THE APP STRAIGHT AWAY; THE RATES ACCOUNT IS WHAT THEY HAVE TO PROVE.
--
-- ================================ WHAT WAS HERE ===============================
--
-- 0177 made "Add a property" a CLAIM an officer verifies before any link is
-- created. That was the right answer to the question it was asked, which was
-- "how do we stop somebody reading another owner's rates", and it answered it by
-- holding back EVERYTHING: the bin days, the zoning, booking a bulky waste pickup
-- and reporting a pothole outside their own house, none of which is private.
-- A new resident registered and then waited days to be told which bin goes out.
--
-- ============================ WHAT IT IS NOW ==================================
--
-- Two different things are separated, because they carry different risk:
--
--   1. THE PROPERTY. Bin days, zoning, lodging requests and bookings against it.
--      None of it is private to the owner, so the resident links the property
--      themselves, at sign-up or from My Properties, and has it immediately.
--
--   2. THE RATES ACCOUNT. The balance, the ledger, the notices, the owner's name,
--      paying, direct debit and hardship. That IS the owner's private financial
--      affairs, so it opens only when the resident proves they hold the rates
--      notice: the assessment number AND (by default) the amount of the latest
--      notice. A tenant never gets it, whatever they type.
--
-- A SELF-DECLARED LINK IS NOT A COUNCIL RECORD. It lives in its own table and is
-- never written into property.property_role, so nothing on the staff side (owner
-- of record on a certificate, the rates roll, notices to owners, proof of
-- residency for a parking permit) ever treats "somebody said so in the app" as
-- the council's own answer. An officer can promote one into the register once
-- they are satisfied, which is a deliberate act with their name on it.
--
-- Every resident read that asked "is this property theirs" now asks
-- property.resident_property_access, which is the union of the two, so the
-- rule for rates access is written ONCE, here, rather than in eleven queries.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. THE LINK
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.portal_property_link (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id           uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  account_id            uuid REFERENCES property.portal_account(id) ON DELETE SET NULL,
  property_id           uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
  -- What the RESIDENT said they are. owner covers "I own it or I pay the rates".
  relationship          text NOT NULL,
  status                text NOT NULL DEFAULT 'active',
  -- not_applicable: a tenant or occupier, who never sees rates.
  -- unverified:     an owner or agent who has not proved the notice yet.
  -- verified:       proved; rates open.
  -- locked:         too many wrong attempts; see locked_until.
  -- staff_check:    cannot be proved online (no notice issued yet); an officer decides.
  rates_status          text NOT NULL DEFAULT 'unverified',
  rates_assessment_id   uuid REFERENCES property.rate_assessment(id) ON DELETE SET NULL,
  rates_verified_at     timestamptz,
  rates_verified_method text,
  failed_attempts       integer NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  -- Does the resident's surname appear on the owner/ratepayer record? Computed when
  -- rates are proved, and shown to the officer. NULL where there was nothing to compare.
  name_matches          boolean,
  -- The officer's look at it afterwards. It never gates the resident.
  staff_check           text NOT NULL DEFAULT 'unchecked',
  staff_checked_by      uuid,
  staff_checked_at      timestamptz,
  staff_note            text,
  ended_at              timestamptz,
  ended_by              text,
  end_reason            text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT portal_property_link_rel_chk     CHECK (relationship IN ('owner','agent','tenant','occupier')),
  CONSTRAINT portal_property_link_status_chk  CHECK (status IN ('active','ended')),
  CONSTRAINT portal_property_link_rates_chk   CHECK (rates_status IN ('not_applicable','unverified','verified','locked','staff_check')),
  CONSTRAINT portal_property_link_staff_chk   CHECK (staff_check IN ('unchecked','confirmed','queried','recorded')),
  CONSTRAINT portal_property_link_endby_chk   CHECK (ended_by IS NULL OR ended_by IN ('resident','staff','system')),
  -- A tenant or occupier can never hold a verified rates link. Enforced here as well
  -- as in the service, so no future route can write one.
  CONSTRAINT portal_property_link_tenant_rates_chk
    CHECK (relationship IN ('owner','agent') OR rates_status = 'not_applicable'),
  CONSTRAINT portal_property_link_verified_chk
    CHECK (rates_status <> 'verified' OR (rates_verified_at IS NOT NULL AND rates_assessment_id IS NOT NULL)),
  CONSTRAINT portal_property_link_ended_chk
    CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_portal_link_active
  ON property.portal_property_link (customer_id, property_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_portal_link_property ON property.portal_property_link (property_id);
CREATE INDEX IF NOT EXISTS idx_portal_link_check    ON property.portal_property_link (staff_check) WHERE status = 'active';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_portal_link_ts') THEN
    CREATE TRIGGER trg_portal_link_ts BEFORE INSERT OR UPDATE ON property.portal_property_link
      FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_audit_portal_link') THEN
    CREATE TRIGGER trg_audit_portal_link AFTER INSERT OR UPDATE OR DELETE ON property.portal_property_link
      FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. WHAT HAPPENED TO IT, IN ORDER
--
-- Every attempt to prove the rates account, right or wrong, and every staff
-- action. What the resident TYPED is deliberately not stored: a wrong guess at
-- an assessment number may be somebody else's, and a log of guesses is a list
-- of other people's accounts.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.portal_property_link_event (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  link_id     uuid NOT NULL REFERENCES property.portal_property_link(id) ON DELETE CASCADE,
  event       text NOT NULL,
  detail      text,
  staff_user  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT portal_link_event_chk CHECK (event IN (
    'linked','relationship_changed','rates_verified','rates_failed','rates_locked',
    'rates_staff_check','staff_confirmed','staff_queried','staff_recorded','staff_rates_granted',
    'staff_rates_removed','ended_by_resident','ended_by_staff','ended_by_system'))
);
CREATE INDEX IF NOT EXISTS idx_portal_link_event ON property.portal_property_link_event (link_id, created_at);

-- ---------------------------------------------------------------------------
-- 3. THE ONE ANSWER TO "WHICH PROPERTIES, AND MAY THEY SEE THE RATES"
--
-- The ratepaying roles here are the same three the API names RATEPAYING_ROLES,
-- and db/propertylinktest.js reads both and fails if they drift.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW property.resident_property_access AS
  SELECT pr.customer_id,
         pr.property_id,
         pr.role                                   AS relationship,
         'council'::text                           AS source,
         (pr.role IN ('owner','ratepayer','agent')) AS rates_access,
         pr.id                                     AS link_id
    FROM property.property_role pr
   WHERE pr.is_current
  UNION ALL
  SELECT l.customer_id,
         l.property_id,
         l.relationship,
         'self'::text,
         (l.rates_status = 'verified' AND l.relationship IN ('owner','agent')),
         l.id
    FROM property.portal_property_link l
   WHERE l.status = 'active';

-- ---------------------------------------------------------------------------
-- 3a. MATCHING A TYPED ADDRESS TO THE REGISTER
--
-- At sign-up there is no address typeahead (the resident is not signed in yet),
-- so "2 Worth St, Chullora" has to find "2 Worth Street, Chullora NSW 2190".
-- The key lower-cases, drops punctuation, the state and the postcode, and spells
-- out the common street types. It is used for an EXACT comparison and the link
-- is only made when exactly one property has the key: "2 Worth St" never lands on
-- "12 Worth St", and anything ambiguous goes to an officer as a claim.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION property.address_key(p text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT btrim(regexp_replace(
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(
      ' ' || regexp_replace(lower(COALESCE(p, '')), '[^a-z0-9/]+', ' ', 'g') || ' ',
      ' (nsw|vic|qld|wa|sa|tas|act|nt) ', ' ', 'g'),
      ' [0-9]{4} ', ' ', 'g'),
      ' st ', ' street ', 'g'),
      ' (ave|av) ', ' avenue ', 'g'),
      ' rd ', ' road ', 'g'),
      ' dr ', ' drive ', 'g'),
      ' (cres|cr) ', ' crescent ', 'g'),
      ' pl ', ' place ', 'g'),
      ' ct ', ' court ', 'g'),
      ' cl ', ' close ', 'g'),
      ' pde ', ' parade ', 'g'),
      ' hwy ', ' highway ', 'g'),
      ' ln ', ' lane ', 'g'),
      ' tce ', ' terrace ', 'g'),
      ' (blvd|bvd) ', ' boulevard ', 'g'),
      ' cct ', ' circuit ', 'g'),
    '\s+', ' ', 'g'))
$$;
CREATE INDEX IF NOT EXISTS idx_property_address_key ON property.property (property.address_key(formatted_address)) WHERE status = 'active';

-- ---------------------------------------------------------------------------
-- 4. A CLAIM CAN NOW BE OVERTAKEN
--
-- The screenshot that started this: a resident's "2 Worth St, Chullora, with the
-- council to verify" card sat above the same 2 Worth St, already linked, because
-- nothing ever closed a claim when the property arrived by another route.
-- 'superseded' is that outcome, and every pending claim already in that state is
-- closed now.
-- ---------------------------------------------------------------------------
ALTER TABLE property.portal_property_claim DROP CONSTRAINT IF EXISTS portal_property_claim_status_chk;
ALTER TABLE property.portal_property_claim
  ADD CONSTRAINT portal_property_claim_status_chk CHECK (status IN ('pending','approved','rejected','superseded'));
ALTER TABLE property.portal_property_claim DROP CONSTRAINT IF EXISTS portal_property_claim_rel_chk;
ALTER TABLE property.portal_property_claim
  ADD CONSTRAINT portal_property_claim_rel_chk CHECK (relationship IS NULL OR relationship IN ('owner','ratepayer','agent','tenant','occupier','other'));

UPDATE property.portal_property_claim pc
   SET status = 'superseded',
       property_id = pp.id,
       reviewed_at = now(),
       review_note = 'Already linked to this account, so the request was closed.'
  FROM property.property_role pr
  JOIN property.property pp ON pp.id = pr.property_id
 WHERE pc.status = 'pending'
   AND pr.customer_id = pc.customer_id
   AND pr.is_current
   AND lower(btrim(pp.formatted_address)) = lower(btrim(pc.address_text));

-- ---------------------------------------------------------------------------
-- 5. THE COUNCIL'S SETTING
--
-- settings.residentApp.propertyLinking:
--   selfLink    true   residents link a property themselves (false = the old
--                      staff-verified claim for every property)
--   ratesProof  'assessment_and_notice' (default) | 'assessment_only' | 'staff'
--   maxAttempts 5      wrong attempts before the rates proof locks for a day
-- Defaults are applied in code when the key is absent; nothing is written here,
-- so a council that never opens the setting gets the defaults.
-- ---------------------------------------------------------------------------
