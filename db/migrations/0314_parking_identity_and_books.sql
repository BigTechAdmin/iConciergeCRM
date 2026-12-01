-- ===========================================================================
-- 0314  PROVING WHO SOMEBODY IS, AND THE VISITOR BOOK AS COUNCILS SELL IT
-- ===========================================================================
-- Two things that turned out to be the same delivery.
--
-- ---------------------------------------------------------------------------
-- PART ONE: IDENTITY, WHICH IS NOT THE SAME QUESTION AS ADDRESS
-- ---------------------------------------------------------------------------
-- The module could already prove that somebody LIVES at a property, four ways,
-- starting with the council's own rates record. What it could not do was prove
-- that the person applying is the person they say they are, and the two are
-- different questions that a single word ("verification") keeps collapsing:
--
--   IDENTITY  is this really Jane Smith, born on that date?
--   ADDRESS   does Jane Smith live at 47 Kentucky Street?
--
-- The council's own register answers the second for an owner-occupier and says
-- nothing about the first, which is fine, because the rates record IS the
-- council's own evidence. It answers neither for a tenant, and that is the gap:
-- the person who leases rather than owns is not in the rates record, so under
-- the old module they uploaded a lease and waited for an officer.
--
-- WHAT CHANGES IT. The Australian Government's Document Verification Service
-- checks a document against the issuing authority's own record, and its
-- checkable list includes ADDRESS DETAILS FROM THE AUSTRALIAN ELECTORAL
-- COMMISSION. A tenant enrolled to vote at the property can have their address
-- confirmed against the roll in seconds, with no document and no officer. That
-- is stronger evidence than a utility bill and it is instant.
--
-- WHY THIS IS A REGISTRY AND NOT AN INTEGRATION. A council cannot connect to
-- the DVS directly: becoming a gateway service provider costs $25,000 to apply
-- and $25,000 more on production access, so every council reaches it through a
-- reseller, and which reseller is the council's own commercial decision. So
-- this is shaped exactly like the payment gateways beside it: a catalogue of
-- providers, each declaring what it can prove, with the council entering its
-- own credentials, and a SIMULATOR as the default so that nothing in a fresh
-- install ever calls anybody.
--
-- ---------------------------------------------------------------------------
-- PART TWO: A VISITOR BOOK IS NOT A RESIDENT PERMIT
-- ---------------------------------------------------------------------------
-- The module modelled a visitor permit as a permit with a quota hanging off it,
-- which borrowed too much from the resident permit beside it. A council sells
-- one-day single-use visitor permits in lots of FIVE, TEN or TWENTY-FIVE, at
-- three different prices, against a yearly entitlement of twenty-five days per
-- property however many lots are bought. Two things were missing:
--
--   • the BOOK SIZE is a purchase option with its own price, and the schema
--     could only price a permit by which of the household's it was;
--   • the YEARLY CAP is on the property and across every book, and the schema
--     could only count against the books that had been bought — so a resident
--     could buy three lots of twenty-five and have seventy-five days.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. THE BOOK OPTIONS, AND THE CAP
-- ---------------------------------------------------------------------------
/* A fee row for a visitor type IS a book option: this many passes, this price.
   Null for every other kind, where the price depends on which of the
   household's permits it is rather than on how many days are in it.

   Reusing parking_fee rather than inventing a parking_book_option table,
   because a book option is a PRICE and everything that already reads a price —
   the fee register link, the GL account, the concession flag, the receipt
   wording, the loader — applies to it unchanged. A second table would have
   been a second answer to "what does this cost". */
ALTER TABLE property.parking_fee
  ADD COLUMN IF NOT EXISTS book_passes integer;

COMMENT ON COLUMN property.parking_fee.book_passes IS
  'For a visitor type, how many day passes this price buys: the fee row IS the book option. Null for every other kind, where the price depends on which of the household''s permits it is rather than on how many days it contains.';

DO $$ BEGIN
  ALTER TABLE property.parking_fee ADD CONSTRAINT parking_fee_book_passes_chk
    CHECK (book_passes IS NULL OR book_passes BETWEEN 1 AND 500);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

/* Two book options of the same size at the same price for one type would be
   two answers to one question, and the application would take whichever the
   query returned first. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_parking_fee_book
  ON property.parking_fee (permit_type_id, book_passes, concession)
  WHERE book_passes IS NOT NULL;

/* ---- AND THE OLD UNIQUENESS HAS TO MAKE ROOM FOR THEM ------------------
   The original constraint was (permit_type_id, from_seq, concession), which
   says "one price per household sequence per type" and was right while that
   was the only way to price a permit. A book option is not priced by sequence
   at all: three book sizes are three prices for one type, and
   under the old constraint the second of them was a duplicate key.

   So the household-sequence rule becomes a PARTIAL unique index that applies
   only to rows priced that way, and the book rows are governed by the index
   above instead. Both rules still hold; neither now claims the other's rows. */
ALTER TABLE property.parking_fee
  DROP CONSTRAINT IF EXISTS parking_fee_permit_type_id_from_seq_concession_key;

CREATE UNIQUE INDEX IF NOT EXISTS uq_parking_fee_seq
  ON property.parking_fee (permit_type_id, from_seq, concession)
  WHERE book_passes IS NULL;

/* THE CAP IS ON THE PROPERTY AND ACROSS EVERY BOOK. A published twenty-five a
   year is an entitlement, not a basket size: a resident who buys a lot of
   twenty-five and then another lot of twenty-five has bought fifty days and is
   entitled to twenty-five. Null means a council sets no yearly ceiling, which
   is a real choice and not an omission. */
ALTER TABLE property.parking_type
  ADD COLUMN IF NOT EXISTS max_passes_per_year integer;

COMMENT ON COLUMN property.parking_type.max_passes_per_year IS
  'The most visitor day passes one property may USE in the entitlement period, across every book it has bought. Commonly 25. Null means no yearly ceiling. Distinct from passes_per_book, which is how many days one purchase contains.';

DO $$ BEGIN
  ALTER TABLE property.parking_type ADD CONSTRAINT parking_type_year_cap_chk
    CHECK (max_passes_per_year IS NULL OR max_passes_per_year BETWEEN 1 AND 500);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------------------
-- 1b. THE WHOLE-STREET DUPLICATE NOBODY COULD HIT A CONSTRAINT ON
-- ---------------------------------------------------------------------------
/* UNIQUE (area_id, street_id, house_from, house_to, segment_note) looks like it
   stops a street being mapped into the same area twice, and for a house-number
   range it does. For a WHOLE street it does nothing at all: all three of the
   last columns are NULL, and in SQL two NULLs are not equal, so every "add this
   whole street to this area" row is unique no matter how many identical ones
   are already there.
 
   That is not a theoretical hole. It means a council pressing "Add a street"
   twice gets two identical mappings, the ON CONFLICT clause in saveAreaStreet
   never fires for the commonest kind of mapping there is, and a seed that runs
   twice doubles its own data — which is how this was found.
 
   Postgres 15 added NULLS NOT DISTINCT for exactly this, so the constraint can
   now say what it always meant. The duplicates already created are collapsed
   first, keeping the oldest row of each set, because the constraint cannot be
   added over them. */
DELETE FROM property.parking_area_street a
 USING property.parking_area_street b
 WHERE a.area_id = b.area_id
   AND a.street_id = b.street_id
   AND a.house_from IS NOT DISTINCT FROM b.house_from
   AND a.house_to IS NOT DISTINCT FROM b.house_to
   AND a.segment_note IS NOT DISTINCT FROM b.segment_note
   AND a.ctid > b.ctid;

ALTER TABLE property.parking_area_street
  DROP CONSTRAINT IF EXISTS parking_area_street_area_id_street_id_house_from_house_to_s_key;

/* BOTH exceptions, and the second one is the one that bit. Adding a UNIQUE
   constraint builds an index of the same name, so re-running this against a
   database that already has it raises duplicate_table ("relation already
   exists") and not duplicate_object, and a handler that caught only the latter
   made the migration fail on its second run. Re-runnability is not a nicety
   here: it is how an install somebody upgraded by hand gets back in step. */
DO $$ BEGIN
  ALTER TABLE property.parking_area_street
    ADD CONSTRAINT uq_parking_area_street
    UNIQUE NULLS NOT DISTINCT (area_id, street_id, house_from, house_to, segment_note);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

-- ---------------------------------------------------------------------------
-- 2. HOW A COUNCIL REACHES AN IDENTITY PROVIDER
-- ---------------------------------------------------------------------------
/* One row, like every other singleton configuration in this product, because a
   council has one identity arrangement at a time. The secret is sealed by the
   same vault that holds the payment credential and the AI key, so a stolen
   database backup does not hand over the council's identity facility. */
CREATE TABLE IF NOT EXISTS property.parking_identity_config (
  id          integer PRIMARY KEY DEFAULT 1,
  /* Which provider from the catalogue in identity.registry.ts. SIMULATOR on a
     fresh install, deliberately: a council that has configured nothing must
     never find this product talking to an identity service on its behalf. */
  provider    text NOT NULL DEFAULT 'SIMULATOR',
  /* simulator answers from the council's own register and says so; live calls
     the provider. Separate from `provider` because a council that has entered
     its DVS credentials still has to decide, deliberately, to start using
     them — exactly as a payment gateway does. */
  mode        text NOT NULL DEFAULT 'simulator',
  api_url     text,
  api_username text,
  /* Sealed. Never selected by the settings screen's own query — see the note
     on resolve() in identity.registry.ts, which is the same shape the payment
     gateway uses and for the same reason. */
  api_secret  text,
  /* WHAT THIS COUNCIL'S ARRANGEMENT CAN ACTUALLY PROVE, which is not a
     property of the provider alone: a DVS reseller sells the document checks
     and the electoral-roll address check separately, and a council that has
     bought one and not the other must not have the module behave as though it
     had both. Stored as the council's answer rather than read off the
     catalogue, so the catalogue describes what is POSSIBLE and this says what
     is PAID FOR. */
  checks_identity boolean NOT NULL DEFAULT true,
  checks_address  boolean NOT NULL DEFAULT false,
  /* Whether a verified identity may prove the ADDRESS by itself, or only
     supports a document an officer still reads. A council whose reseller
     offers the electoral-roll check switches this on; one that does not leaves
     it off and the check strengthens the application without deciding it. */
  address_proves_residency boolean NOT NULL DEFAULT false,
  /* How long a check stands before it has to be made again. An identity check
     is evidence of a MOMENT, not a permanent fact about a person: a council
     renewing a permit three years on should re-check rather than rely on a
     record of something that happened before the last election. */
  valid_months integer NOT NULL DEFAULT 24,
  is_active   boolean NOT NULL DEFAULT false,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_identity_config_singleton CHECK (id = 1),
  CONSTRAINT parking_identity_config_mode_chk CHECK (mode IN ('simulator', 'live')),
  CONSTRAINT parking_identity_config_months_chk CHECK (valid_months BETWEEN 1 AND 120),
  /* A council cannot switch on an address rule it has not bought the check
     for. Refused by the database rather than by a screen, because the rule
     decides whether somebody gets a permit without an officer reading
     anything. */
  CONSTRAINT parking_identity_config_address_chk
    CHECK (NOT address_proves_residency OR checks_address)
);

INSERT INTO property.parking_identity_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

DROP TRIGGER IF EXISTS trg_parking_identity_config_ts ON property.parking_identity_config;
CREATE TRIGGER trg_parking_identity_config_ts BEFORE INSERT OR UPDATE ON property.parking_identity_config
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- ---------------------------------------------------------------------------
-- 3. WHAT A CHECK PROVED, AND NOTHING ELSE
-- ---------------------------------------------------------------------------
/* =============================================================================
 * THE MOST IMPORTANT TABLE IN THIS MIGRATION, AND THE SHORTEST.
 *
 * WHAT IS DELIBERATELY NOT HERE: the document number, the date of birth, the
 * image of the licence, the name as it appears on the document, and the address
 * the provider returned. None of it.
 *
 * A council does not need any of that and must not hold it. What the council
 * needs to be able to say, years later, is: on this date, this provider
 * confirmed this person's identity against the issuing authority, under this
 * reference, and it did or did not confirm the address. That is the whole
 * evidentiary value of an identity check, and it is five booleans and a
 * reference.
 *
 * Holding the document number as well would turn a parking permit register
 * into a store of identity documents — the single most attractive thing in a
 * council's database to steal, assembled for no reason beyond habit. The last
 * four characters are kept, because a resident ringing to ask which licence
 * they used has to be told something, and four characters identify a document
 * to the person holding it without identifying it to anybody else.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.parking_identity_check (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  /* Which verification this was made for, where it was made for one. Null for
     a check a resident ran from their account before applying for anything,
     which is a thing worth letting them do: the answer is then already there
     when they apply. */
  verification_id uuid REFERENCES property.parking_verification(id) ON DELETE SET NULL,
  provider      text NOT NULL,
  status        text NOT NULL DEFAULT 'pending',
  /* WHAT KIND of document or record was checked, so an officer and a resident
     can both say "the driver licence one" without the number being stored. */
  document_kind text,
  /* The last four characters, and never more. See the note above. */
  document_last4 text,
  -- ---- WHAT WAS PROVEN -------------------------------------------------
  name_matched    boolean,
  dob_matched     boolean,
  address_matched boolean,
  /* The council property the checked address resolved to, where it resolved to
     one. This is the column that lets an electoral-roll check prove residency:
     the provider confirms the roll holds that address for that person, and this
     records which of the council's own properties that address IS. */
  matched_property_id uuid REFERENCES property.property(id) ON DELETE SET NULL,
  /* The provider's own reference, which is what a council quotes back to them
     when a resident disputes the outcome. Worth more than anything else here. */
  reference     text,
  /* The sentence a person reads, composed when the answer came back. Stored
     rather than recomposed, for the same reason the plate check stores the
     answer it gave: what somebody was TOLD is the fact, and recomputing it
     later from a provider whose rules have changed would be a different claim. */
  detail        text,
  checked_at    timestamptz,
  /* An identity check is evidence of a moment. After this it has to be made
     again rather than relied on. */
  expires_at    timestamptz,
  /* Null where the resident ran it themselves from the app, which is the
     common case and the point of building it. */
  checked_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_identity_check_status_chk
    CHECK (status IN ('pending', 'verified', 'refused', 'expired', 'error')),
  CONSTRAINT parking_identity_check_last4_chk
    CHECK (document_last4 IS NULL OR length(document_last4) <= 4),
  /* A verified check with nothing written on it cannot be audited, exactly as a
     verified address cannot. */
  CONSTRAINT parking_identity_check_detail_chk
    CHECK (status <> 'verified' OR detail IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_parking_identity_check_customer
  ON property.parking_identity_check (customer_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_parking_identity_check_verification
  ON property.parking_identity_check (verification_id);

DROP TRIGGER IF EXISTS trg_parking_identity_check_ts ON property.parking_identity_check;
CREATE TRIGGER trg_parking_identity_check_ts BEFORE INSERT OR UPDATE ON property.parking_identity_check
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- ---------------------------------------------------------------------------
-- 4. THE VERIFICATION LEARNS A FIFTH METHOD
-- ---------------------------------------------------------------------------
/* `identity_check` joins rates_record, register_occupier, document and
   posted_code. It sits SECOND in strength, behind the council's own rates
   record and ahead of its occupier links: the electoral roll is another
   government register maintained against the person rather than against the
   council's own filing, and enrolment is compulsory. */
DO $$ BEGIN
  ALTER TABLE property.parking_verification DROP CONSTRAINT IF EXISTS parking_verification_method_chk;
  ALTER TABLE property.parking_verification ADD CONSTRAINT parking_verification_method_chk
    CHECK (method IN ('rates_record', 'register_occupier', 'document', 'posted_code', 'identity_check'));
END $$;

/* Which identity check a verification relied on, where it relied on one. */
ALTER TABLE property.parking_verification
  ADD COLUMN IF NOT EXISTS identity_check_id uuid REFERENCES property.parking_identity_check(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- 5. TELLING SOMEBODY BEFORE IT RUNS OUT
-- ---------------------------------------------------------------------------
/* A council's own page typically says it MAY send a renewal notice about a
   month before expiry and that renewing is the resident's responsibility. A permit
   that lapses without warning is a parking ticket, so this product sends one.
   Recorded on the permit so the sweep cannot send it twice: a reminder that
   arrives every night until the permit expires is a reminder nobody reads. */
ALTER TABLE property.parking_permit
  ADD COLUMN IF NOT EXISTS expiry_notice_sent_at timestamptz;

COMMENT ON COLUMN property.parking_permit.expiry_notice_sent_at IS
  'When the holder was told the permit is about to run out. Recorded so the nightly sweep sends it once rather than every night until it expires.';
