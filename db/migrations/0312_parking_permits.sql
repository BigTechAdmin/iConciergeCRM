-- =============================================================================
-- 0312_parking_permits.sql — resident, visitor and carer parking permits, with
-- the residency proof, the digital permit and the ranger's plate check.
--
-- Modelled on the resident parking schemes NSW councils publish, and built so
-- that every rule it encodes is a COUNCIL SETTING rather than one council's
-- answer baked in. Each council's rules differ
-- and the differences are not cosmetic: the number of permits a household may
-- hold, whether off-street parking disqualifies you, how long a lease has to
-- run, and which documents prove an address are all live local decisions.
--
-- =============================================================================
-- WHY THIS HANGS OFF property.permit RATHER THAN BEING ITS OWN LIFECYCLE
-- =============================================================================
-- A parking permit IS a permit. It is applied for, assessed, approved, paid for,
-- issued, expires, is renewed and can be cancelled, and property.permit already
-- does all of that with a number, a status, a fee ledger, conditions, events and
-- a resident application path the portal already serves (apply, pay, view,
-- withdraw). Rebuilding that here would be a second permit lifecycle to keep in
-- step with the first, and the second one always drifts.
--
-- So property.parking_permit is a 1:1 EXTENSION of a permit row, carrying only
-- what is true of parking and of nothing else: the area, the household the
-- entitlement was counted against, the sequence within that household, and the
-- codes the permit is displayed and checked by.
--
-- =============================================================================
-- THE FIVE THINGS THIS DOES THAT A WINDSCREEN STICKER CANNOT
-- =============================================================================
--   1. THE COUNCIL ALREADY KNOWS WHO LIVES THERE. The hardest part of a parking
--      permit scheme is proving the applicant lives at the address, and every
--      standalone permit product has to do it by reading uploaded documents
--      because it has no property register. This one is INSIDE the register: an
--      owner-occupier on the rates record needs no document at all, which is
--      what a council's own published page says it does by hand: we will verify
--      your rates information, so there is no need to attach it. See
--      parking_verification.
--   2. A VEHICLE IS A RECORD, NOT A STRING ON A PERMIT. So "one permit per
--      vehicle" is enforceable across the whole council rather than per
--      application, a vehicle change is recorded rather than overwritten, and a
--      renewal does not retype the plate.
--   3. A VISITOR PASS IS ACTIVATED, NOT SCRATCHED. A scratch card cannot be
--      checked by anybody: a ranger looking at one can see a date has been
--      rubbed off and nothing else. An activated day is a row, so the ranger's
--      plate check answers it.
--   4. EVERY CHECK IS RECORDED. An enforcement tool that cannot say who looked
--      up which plate, where and when, is not evidence, and a contested
--      infringement is exactly when that matters.
--   5. AN AREA MAPPING THAT ADMITS IT IS AMBIGUOUS. Published schemes have
--      streets in three different zones, and zones defined by a segment of a
--      street. A
--      system that resolved an address to one area by guessing would hand a
--      resident a permit for the wrong zone, and they would find out from a
--      fine. This one returns every candidate and makes somebody choose.
--
-- Idempotent and council-agnostic. No council's street names, zone names or
-- fees are in this file: they are reference and demonstration seeds.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. THE AREAS a permit can be valid in
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.parking_area (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        citext UNIQUE NOT NULL,
  name        text NOT NULL,
  /* WHAT THE SIGN IN THE STREET ACTUALLY SAYS. Councils' own pages use both
     "Permit Holders Excepted" and "Permit Holders Accepted", and a resident
     comparing their permit against a sign is entitled to read the same words
     on both. So the council types its own sign wording rather than this
     product choosing one and being wrong in half the state. */
  sign_text   text,
  /* The council's own description of the area, shown to a resident deciding
     whether this is theirs. */
  description text,
  notes       text,
  is_active   boolean NOT NULL DEFAULT true,
  seq         integer NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_parking_area_active ON property.parking_area (is_active, seq, name);

DROP TRIGGER IF EXISTS trg_parking_area_ts ON property.parking_area;
CREATE TRIGGER trg_parking_area_ts BEFORE INSERT OR UPDATE ON property.parking_area
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON TABLE property.parking_area IS
  'A resident parking area (zone): the set of streets one permit is valid in. The council names them and types its own sign wording, because a resident comparing a permit against a sign in the street must read the same words on both.';

-- ---------------------------------------------------------------------------
-- 2. WHICH STREETS ARE IN IT, and the part that has to be allowed to be unsure
-- ---------------------------------------------------------------------------
/* =============================================================================
 * KEYED ON THE COUNCIL'S OWN STREET REGISTER, not on typed street names.
 *
 * property.street already holds the name, the type and the SUBURB, which is
 * what settles the case published zone lists have to qualify by hand:
 * "Bellevue Road (Bellevue Hill)" is a different street from "Bellevue Road
 * (Double Bay)" and they are in different zones. A text column would have made
 * that a parsing problem; a street_id makes it a fact.
 *
 * ---- A STREET MAY BE IN SEVERAL AREAS, ON PURPOSE -------------------------
 * There is no unique constraint on street_id, and that is the schema agreeing
 * with reality rather than a missing one. In published zone lists one whole
 * street is routinely named in three zones and another in five. Where the whole
 * street is in several areas the
 * mapping is genuinely ambiguous and the service says so (see
 * parking.service.ts, areasForProperty) rather than picking the first row.
 *
 * ---- AND A ZONE CAN BE PART OF A STREET -----------------------------------
 * A zone is commonly published as one street "between" two cross streets.
 * Two ways to say that, and both are here because councils hold it
 * both ways:
 *
 *   house_from / house_to   when the council knows the numbers. Then an address
 *                           resolves exactly, with no human in the loop.
 *   segment_note            when it only knows the words. Then the mapping is
 *                           flagged as needing a person, the note is shown to
 *                           them, and the module does not pretend to have
 *                           resolved it.
 *
 * The second one is the honest option and most councils will use it at first.
 * A module that offered only the first would have councils inventing number
 * ranges, and an invented range is a resident refused a permit they are
 * entitled to.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.parking_area_street (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  area_id     uuid NOT NULL REFERENCES property.parking_area(id) ON DELETE CASCADE,
  street_id   uuid NOT NULL REFERENCES property.street(id) ON DELETE CASCADE,
  /* The house-number range this area covers on that street. Both null means the
     whole street. Text rather than integer because a NSW address is "12A",
     "1/14" and "Lot 3" as often as it is a number; the comparison below
     extracts the leading digits. */
  house_from  text,
  house_to    text,
  /* The council's own words for a part-street, where it has no numbers. A row
     with this set and no range is NOT automatically resolvable, and the service
     treats it as a candidate needing a decision rather than an answer. */
  segment_note text,
  /* Only the EVEN or only the ODD side, which is how a council describes a zone
     that stops at the middle of the road. Null means both sides. */
  side        text,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_area_street_side_chk CHECK (side IS NULL OR side IN ('even', 'odd')),
  UNIQUE (area_id, street_id, house_from, house_to, segment_note)
);
CREATE INDEX IF NOT EXISTS idx_parking_area_street_street ON property.parking_area_street (street_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_parking_area_street_area ON property.parking_area_street (area_id);

DROP TRIGGER IF EXISTS trg_parking_area_street_ts ON property.parking_area_street;
CREATE TRIGGER trg_parking_area_street_ts BEFORE INSERT OR UPDATE ON property.parking_area_street
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON TABLE property.parking_area_street IS
  'Which streets, or parts of streets, are in a parking area. Keyed on the council''s own street register so a street name that exists in two suburbs is two different streets rather than a parsing problem. A street may appear in several areas, because in a real council it does, and the module reports the ambiguity instead of guessing.';

-- ---------------------------------------------------------------------------
-- 3. THE PARKING CONFIGURATION OF A PERMIT TYPE
-- ---------------------------------------------------------------------------
/* An extension of property.permit_type rather than a second catalogue. The
 * generic catalogue already decides a type's name, its public description, its
 * fee and whether a resident may apply for it online, and the resident app
 * already renders it. What is parking's own is the shape of the thing: does it
 * need a vehicle, is it a day-pass book, how many may a household hold, and
 * what proves the address.
 *
 * ONE ROW PER PARKING TYPE, keyed by the permit type, so a council cannot end
 * up with two parking configurations for one catalogue entry. */
CREATE TABLE IF NOT EXISTS property.parking_type (
  permit_type_id uuid PRIMARY KEY REFERENCES property.permit_type(id) ON DELETE CASCADE,
  /* WHAT KIND OF PARKING PERMIT THIS IS, which decides the whole shape of the
     application and cannot be derived from anything else:
       resident  one or more named vehicles, valid for a period in one area.
       visitor   a BOOK of single-day passes, not tied to a vehicle until the
                 day is activated. Councils sell these in lots, commonly 5, 10 and 25.
       carer     named vehicles belonging to somebody else (a health provider),
                 valid while they are attending the resident.
       business  issued against a non-residential property. Many councils refuse
                 these outright, which is why it is a type a council may simply
                 not create rather than a flag on the others.
       other     a council's own kind, so a scheme this product has not met does
                 not need a migration. */
  kind           text NOT NULL,
  /* Whether a vehicle must be named to issue it. False for a visitor book,
     where the vehicle is named when a day is activated. */
  needs_vehicle  boolean NOT NULL DEFAULT true,
  /* How many vehicles one permit may cover. One for a resident permit; three
     for a carer permit, which is the usual number for nominated providers. */
  max_vehicles   integer NOT NULL DEFAULT 1,
  /* Day passes per book, and the entitlement ceiling across a year. Only
     meaningful for kind='visitor'. */
  passes_per_book integer,
  /* HOW LONG IT LASTS, in months from the day it is ISSUED rather than applied
     for, which is the common rule and the only fair one: a council that
     takes ten working days to process should not spend the resident's permit. */
  months_valid   integer NOT NULL DEFAULT 12,
  /* ---- THE ENTITLEMENT DEFAULTS, overridable per area below ---------------
     max_per_household  how many of THIS type one dwelling may hold at once.
     offstreet_rule     what off-street parking at the property does:
                          ignore   it makes no difference (most councils).
                          disclose the applicant must say how many spaces, and
                                   an officer sees it, but it does not refuse.
                          refuse   any off-street space means no permit, which is
                                   a real rule in named exception streets.
     min_lease_months   how long a tenant's lease must still run. Commonly 6.
     allow_company_vehicle  whether a vehicle registered to a company counts,
                          and if so an authorising letter is required. */
  max_per_household integer,
  offstreet_rule    text NOT NULL DEFAULT 'ignore',
  min_lease_months  integer,
  allow_company_vehicle boolean NOT NULL DEFAULT true,
  /* Vehicles this type is never valid on. Typically "not valid for use on a
     caravan, box trailer, boat trailer or any vehicle which exceeds 3 tonnes".
     A tonnage rather than a list, plus the trailer flag, because those are the
     two shapes every council's exclusion takes. */
  max_tonnes        numeric(6,2),
  exclude_trailers  boolean NOT NULL DEFAULT false,
  /* ---- WHAT PROVES THE ADDRESS -------------------------------------------
     Whether the council's OWN RECORDS are accepted as proof, which is the whole
     advantage of a permit system that lives inside the property register. On by
     default because a council that holds the rates record and then asks the
     ratepayer to prove they live there is asking for something it already has.
     A council can switch it off per type, and some will for a carer permit. */
  accept_rates_record boolean NOT NULL DEFAULT true,
  /* How many proof-of-address documents are required when the register cannot
     answer. Commonly one for a resident permit, and two for a visitor permit
     where the applicant owns the property. */
  documents_required  integer NOT NULL DEFAULT 1,
  /* Whether a code POSTED TO THE PROPERTY is required as well. Off by default
     because it costs a letter and ten days; available because it is the one
     address check a forged PDF cannot beat, and a council with a contested
     scheme may want it. */
  require_posted_code boolean NOT NULL DEFAULT false,
  /* Guidance shown on the resident's application, in the council's own words. */
  eligibility_text  text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_type_kind_chk
    CHECK (kind IN ('resident', 'visitor', 'carer', 'business', 'other')),
  CONSTRAINT parking_type_offstreet_chk
    CHECK (offstreet_rule IN ('ignore', 'disclose', 'refuse')),
  /* A visitor book with no passes in it is a fee for nothing, and a non-visitor
     type with a pass count is a configuration somebody will later read as
     meaningful. Both refused here rather than left to a screen. */
  CONSTRAINT parking_type_passes_chk
    CHECK ((kind = 'visitor') = (passes_per_book IS NOT NULL)),
  CONSTRAINT parking_type_vehicles_chk CHECK (max_vehicles BETWEEN 1 AND 10),
  CONSTRAINT parking_type_months_chk CHECK (months_valid BETWEEN 1 AND 120)
);

DROP TRIGGER IF EXISTS trg_parking_type_ts ON property.parking_type;
CREATE TRIGGER trg_parking_type_ts BEFORE INSERT OR UPDATE ON property.parking_type
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON TABLE property.parking_type IS
  'The parking configuration of a permit type: what kind of parking permit it is, how many vehicles and how long, what a household may hold, what off-street parking does, and what proves the address. An extension of property.permit_type rather than a second catalogue, so the resident app''s existing permit application path serves it.';

-- ---------------------------------------------------------------------------
-- 4. WHERE AN AREA DISAGREES WITH THE DEFAULT
-- ---------------------------------------------------------------------------
/* A scheme is typically uniform except in a handful of named streets, where the
 * entitlement is one permit and only if the property has no off-street space.
 * That single exception is why this table exists: without it a council has to
 * either apply its strictest rule everywhere or keep the exception in an
 * officer's head.
 *
 * Every column is NULLABLE and null means "use the type's default", so an
 * override row says only what differs. A row that repeated the defaults would
 * silently stop tracking them the day the default changed. */
CREATE TABLE IF NOT EXISTS property.parking_entitlement (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_type_id uuid NOT NULL REFERENCES property.permit_type(id) ON DELETE CASCADE,
  area_id        uuid NOT NULL REFERENCES property.parking_area(id) ON DELETE CASCADE,
  max_per_household integer,
  offstreet_rule    text,
  min_lease_months  integer,
  /* WHY this area is different, in the council's words, and shown to the
     resident when it refuses them. "Not eligible" is a door; "properties in
     these three streets are eligible for one permit, and only where there is no
     off-street parking" is an answer. */
  reason         text,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_entitlement_offstreet_chk
    CHECK (offstreet_rule IS NULL OR offstreet_rule IN ('ignore', 'disclose', 'refuse')),
  UNIQUE (permit_type_id, area_id)
);

DROP TRIGGER IF EXISTS trg_parking_entitlement_ts ON property.parking_entitlement;
CREATE TRIGGER trg_parking_entitlement_ts BEFORE INSERT OR UPDATE ON property.parking_entitlement
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- ---------------------------------------------------------------------------
-- 4b. THE FEE, WHICH DEPENDS ON WHICH PERMIT THIS IS AND WHO IS ASKING
-- ---------------------------------------------------------------------------
/* =============================================================================
 * WHY A PARKING PERMIT NEEDS ITS OWN FEE TABLE.
 *
 * Every other permit in this product has ONE price, which is why
 * property.permit_type carries a single fee and a single fee-schedule link.
 * A parking permit does not, and the shape of the difference is the same in
 * every council that charges for them: the price depends on WHICH ONE OF THE
 * HOUSEHOLD'S PERMITS IT IS, and on whether the applicant holds a concession
 * card. A published table is commonly four prices for one permit type:
 *
 *     1st permit, household                 $81.00
 *     2nd permit, household                $219.00
 *     1st permit, pensioner concession      $35.00
 *     2nd permit, pensioner concession      $40.85
 *
 * The second permit costing nearly three times the first is not an accident;
 * it is the policy. A council using the single fee on the permit type would
 * have to choose one of those four numbers and be wrong about three.
 *
 * ---- WHY `seq` IS A FLOOR AND NOT AN EQUALITY ----------------------------
 * A council with four tiers lists 1 and 2. A council that charges the same for
 * the third onwards should not have to add rows for 3, 4, 5. So the row that
 * applies is the one with the HIGHEST seq that is at or below this permit's
 * sequence, which means "2" also prices the third and the tenth until somebody
 * adds a row for 3. A council that genuinely wants to cap the number issues
 * fewer permits; pricing is not where a cap belongs.
 *
 * ---- AND WHY THE AMOUNT IS HERE RATHER THAN IN THE FEE SCHEDULE ----------
 * The council's fee register (property.fee / fee_schedule) is still the source
 * of a fee's revenue account and its adopted amount, and a row here may point
 * at one. What it cannot express is the tiering, because a fee in that register
 * is one adopted number per financial year. So this table holds the TIER and
 * the fee register holds the money's accounting, and a row with a fee_id takes
 * its amount from the schedule rather than restating it.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.parking_fee (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_type_id uuid NOT NULL REFERENCES property.permit_type(id) ON DELETE CASCADE,
  /* The lowest household sequence this price applies from. 1 is the first
     permit, 2 the second and everything after it unless a later row says so. */
  from_seq       integer NOT NULL DEFAULT 1,
  concession     boolean NOT NULL DEFAULT false,
  /* The money, either stated here or taken from the council's own fee register.
     Exactly one of the two, because two prices for one tier is a question
     nobody can answer. */
  amount         numeric(12,2),
  fee_id         uuid REFERENCES property.fee(id) ON DELETE SET NULL,
  /* What the resident is told they are paying for, on the application and on
     the receipt. "Second resident parking permit for this household" is an
     explanation; "Permit fee" beside an unexpected number is a complaint. */
  label          text,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_fee_seq_chk CHECK (from_seq BETWEEN 1 AND 99),
  CONSTRAINT parking_fee_amount_chk
    CHECK ((amount IS NULL) <> (fee_id IS NULL)),
  CONSTRAINT parking_fee_nonneg_chk CHECK (amount IS NULL OR amount >= 0),
  UNIQUE (permit_type_id, from_seq, concession)
);
CREATE INDEX IF NOT EXISTS idx_parking_fee_type
  ON property.parking_fee (permit_type_id, concession, from_seq DESC) WHERE is_active;

DROP TRIGGER IF EXISTS trg_parking_fee_ts ON property.parking_fee;
CREATE TRIGGER trg_parking_fee_ts BEFORE INSERT OR UPDATE ON property.parking_fee
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON TABLE property.parking_fee IS
  'The price of a parking permit, which unlike every other permit in this product depends on which of the household''s permits it is and whether the applicant holds a concession card. The row that applies is the highest from_seq at or below this permit''s sequence, so a council with two tiers does not have to add a row for the third permit and the tenth.';

-- ---------------------------------------------------------------------------
-- 5. A VEHICLE, AS A RECORD RATHER THAN A STRING ON A PERMIT
-- ---------------------------------------------------------------------------
/* =============================================================================
 * WHY THE VEHICLE IS NOT A COLUMN ON THE PERMIT.
 *
 * Three rules become possible the moment it is its own row, and all three are
 * impossible if the plate is text on an application:
 *
 *   • "ONE PERMIT PER VEHICLE", which is nearly every council's rule, is a
 *     question about the whole council and not about one
 *     application. A plate on a permit can only be checked against the permit
 *     it is on.
 *   • A VEHICLE CHANGE IS A RECORD. A resident who sells a car and buys another
 *     has not got a new permit; they have the same permit on a different
 *     vehicle, and a council asked in six months which car the permit was on in
 *     March has to be able to answer. Overwriting a plate destroys that.
 *   • A RENEWAL DOES NOT RETYPE THE PLATE, which is where a transposed
 *     character enters a system and produces an infringement nobody can
 *     explain.
 *
 * ---- THE PLATE IS STORED TWICE, ON PURPOSE --------------------------------
 * `plate` is what the resident typed, because that is what is on their car and
 * what they will read back. `plate_key` is that with spaces, dashes and case
 * removed, and it is what every lookup and every uniqueness rule uses. A ranger
 * typing "ab 12 cd" into a handheld at the kerb must find "AB12CD", and a
 * system that compared the typed forms would miss it and the ranger would write
 * a ticket.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.parking_vehicle (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  /* Whose vehicle the council believes it is. Null for a carer permit's
     provider vehicles, which belong to an organisation and not to a resident. */
  customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  plate       text NOT NULL,
  plate_key   text NOT NULL,
  /* The state or territory of registration. A NSW council's permit scheme is
     full of interstate plates and "NSW" assumed is a plate matched wrongly. */
  plate_state text NOT NULL DEFAULT 'NSW',
  make        text,
  model       text,
  colour      text,
  body_type   text,
  /* Whether the council has seen registration papers for it, which is what
     a council asks for, and what stops a permit being issued against a plate the
     applicant does not have. */
  rego_sighted boolean NOT NULL DEFAULT false,
  rego_expiry  date,
  /* A company car needs an authorising letter, which is a different document
     from the registration and is asked for separately. */
  registered_to_company boolean NOT NULL DEFAULT false,
  company_name text,
  /* The two exclusions nearly every scheme carries, held as facts about the
     vehicle rather than as a judgement made at application time, so a permit
     cannot be renewed onto a vehicle that has since been excluded. */
  is_trailer  boolean NOT NULL DEFAULT false,
  tonnes      numeric(6,2),
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_vehicle_plate_chk CHECK (btrim(plate) <> ''),
  CONSTRAINT parking_vehicle_key_chk CHECK (plate_key = upper(regexp_replace(plate, '[^A-Za-z0-9]', '', 'g')))
);
/* UNIQUE ON THE KEY AND THE STATE, not on the plate as typed. "AB-12-CD" and
   "ab12cd" are one vehicle and must not become two records with one permit
   each, which is how "one permit per vehicle" is defeated by a keyboard. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_parking_vehicle_plate
  ON property.parking_vehicle (plate_key, plate_state);
CREATE INDEX IF NOT EXISTS idx_parking_vehicle_customer ON property.parking_vehicle (customer_id);

DROP TRIGGER IF EXISTS trg_parking_vehicle_ts ON property.parking_vehicle;
CREATE TRIGGER trg_parking_vehicle_ts BEFORE INSERT OR UPDATE ON property.parking_vehicle
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON COLUMN property.parking_vehicle.plate_key IS
  'The plate with spaces, dashes and case removed. Every lookup and the uniqueness rule use this, because a ranger typing "ab 12 cd" at the kerb has to find "AB12CD" and a system that compared the typed forms would miss it and the ranger would write a ticket.';

-- ---------------------------------------------------------------------------
-- 6. PROVING THE APPLICANT LIVES THERE
-- ---------------------------------------------------------------------------
/* =============================================================================
 * THE HARDEST PART OF A PARKING PERMIT SCHEME, AND THE ONE THING A SYSTEM
 * INSIDE THE PROPERTY REGISTER CAN DO THAT A STANDALONE PRODUCT CANNOT.
 *
 * A permit is worth money and a parking space in Paddington is worth more, so
 * people do try. A standalone permit product has exactly one tool: read the
 * documents somebody uploaded and believe them. This council already holds the
 * rates record, the ownership register and the occupier links, so the question
 * "does this person live at this address" is often already answered before
 * anybody uploads anything.
 *
 * FOUR METHODS, strongest first, and the method used is recorded on the permit
 * so an officer looking at a two-year-old permit knows WHY it was believed:
 *
 *   rates_record       the applicant is named on the rates record for this
 *                      property, as owner or ratepayer, currently. No document
 *                      is asked for and none is needed. This is what councils
 *                      do by hand today.
 *   register_occupier  the council's own register holds them at the property as
 *                      a tenant or occupier. Weaker than the rates record,
 *                      because a council's occupier data is patchier, but still
 *                      the council's own record rather than the applicant's
 *                      assertion.
 *   document           documents, checked by an officer. The weakest of the
 *                      four and the only one every other product uses. Note
 *                      what this one still has that a standalone product does
 *                      not: the address on the document is checked against a
 *                      property that EXISTS in the register, in a known area.
 *   posted_code        a code posted to the property's own address and typed
 *                      into the app. Slow and it costs a stamp, and it is the
 *                      only one of the four a forged PDF cannot beat. Off
 *                      unless a council turns it on.
 *
 * ---- WHY THE EXPIRED CASE IS A STATUS AND NOT A DELETION ------------------
 * A verification is evidence, and the permit it supported outlives it. So a
 * superseded verification is kept with its outcome, and a renewal makes a NEW
 * one rather than editing the old. "What did the council rely on when it issued
 * this permit" has to be answerable after the lease has been replaced.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.parking_verification (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  property_id uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
  method      text NOT NULL,
  status      text NOT NULL DEFAULT 'pending',
  /* What the council relied on, in a sentence, written by whatever decided it:
     the service for the register methods, an officer for the document one. It
     is what an auditor reads. */
  basis       text,
  /* Set when the decision was made and by whom. Null for the register methods,
     where no person decided anything and saying a person did would be false. */
  decided_at  timestamptz,
  decided_by  uuid REFERENCES platform.app_user(id),
  refused_reason text,
  /* ---- THE POSTED CODE ---------------------------------------------------
     The code itself is NOT stored. Only a hash, exactly as a password is: the
     code proves possession of the letter, and a code readable out of the
     database by anybody with a query would prove nothing. `code_posted_at` is
     when the letter went into the mail run, `code_expires_at` bounds it so an
     old letter found in a drawer is not a permit, and the attempt counter stops
     a code being guessed digit by digit. */
  code_hash   text,
  code_posted_at timestamptz,
  code_expires_at timestamptz,
  code_attempts  integer NOT NULL DEFAULT 0,
  code_confirmed_at timestamptz,
  /* Facts the applicant stated that the council cannot look up, kept here
     because they are part of what was relied on: how many off-street spaces the
     property has, and when their lease runs to. */
  offstreet_spaces integer,
  lease_end_date   date,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_verification_method_chk
    CHECK (method IN ('rates_record', 'register_occupier', 'document', 'posted_code')),
  CONSTRAINT parking_verification_status_chk
    CHECK (status IN ('pending', 'verified', 'refused', 'superseded')),
  /* A verified verification has to say what was relied on. An empty basis on a
     verified record is the one state that would make the whole table decorative. */
  CONSTRAINT parking_verification_basis_chk
    CHECK (status <> 'verified' OR basis IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_parking_verification_cust
  ON property.parking_verification (customer_id, property_id, status);
CREATE INDEX IF NOT EXISTS idx_parking_verification_queue
  ON property.parking_verification (status, created_at) WHERE status = 'pending';

DROP TRIGGER IF EXISTS trg_parking_verification_ts ON property.parking_verification;
CREATE TRIGGER trg_parking_verification_ts BEFORE INSERT OR UPDATE ON property.parking_verification
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON TABLE property.parking_verification IS
  'How the council satisfied itself that an applicant lives at the address, and what it relied on. Four methods, strongest first: the rates record already names them, the register holds them as an occupier, documents an officer checked, or a code posted to the property. The method is kept on the permit so a two-year-old permit can still say why it was believed.';
COMMENT ON COLUMN property.parking_verification.code_hash IS
  'A hash, never the code. The posted code proves possession of a letter sent to the property, and a code readable out of the database would prove nothing.';

-- ---------------------------------------------------------------------------
-- 7. THE DOCUMENTS, where documents were needed
-- ---------------------------------------------------------------------------
/* The bytes live in property.attachment, which is this product's one document
 * store: it carries the encryption at rest, the external-store path, the
 * records classification and the disposal sentence. What is here is what the
 * document IS and whether an officer accepted it, because "a lease" and "an
 * electricity bill" satisfy different rules and a filename does not say which. */
CREATE TABLE IF NOT EXISTS property.parking_evidence (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  verification_id uuid NOT NULL REFERENCES property.parking_verification(id) ON DELETE CASCADE,
  /* The kind the applicant says it is, from the council's own accepted list. */
  kind           text NOT NULL,
  attachment_id  uuid REFERENCES property.attachment(id) ON DELETE SET NULL,
  /* What an officer made of it, separately from what it claims to be. A
     document can be the right kind and still name somebody else. */
  accepted       boolean,
  officer_note   text,
  /* The date ON the document, where it has one, so "current" can be a rule
     rather than a judgement. A council that requires a utility bill no older
     than three months can only enforce that if the date is a column. */
  document_date  date,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_parking_evidence_verification
  ON property.parking_evidence (verification_id);

DROP TRIGGER IF EXISTS trg_parking_evidence_ts ON property.parking_evidence;
CREATE TRIGGER trg_parking_evidence_ts BEFORE INSERT OR UPDATE ON property.parking_evidence
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

/* THE ACCEPTED DOCUMENT KINDS, as reference data a council edits rather than a
 * CHECK constraint, because this is the list that differs most between
 * councils and differs even between types in ONE council. A published scheme
 * will accept a vehicle registration as proof of address for a visitor permit
 * and not for a resident permit, and accept a rates notice for a visitor permit while
 * verifying rates itself for a resident one. A constraint would have made that
 * a migration. */
CREATE TABLE IF NOT EXISTS property.parking_document_kind (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        citext UNIQUE NOT NULL,
  name        text NOT NULL,
  /* What this document is capable of proving, which is not the same as what the
     council asks for. A lease proves tenancy; a licence proves an address. */
  proves      text NOT NULL,
  /* How recent it has to be, in months. Null means no rule. */
  max_age_months integer,
  /* Whether the document must be in the applicant's own name, which is the
     commonest reason an officer refuses one. */
  must_name_applicant boolean NOT NULL DEFAULT true,
  guidance    text,
  is_active   boolean NOT NULL DEFAULT true,
  seq         integer NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_document_kind_proves_chk
    CHECK (proves IN ('address', 'tenancy', 'vehicle', 'concession', 'care', 'company'))
);

DROP TRIGGER IF EXISTS trg_parking_document_kind_ts ON property.parking_document_kind;
CREATE TRIGGER trg_parking_document_kind_ts BEFORE INSERT OR UPDATE ON property.parking_document_kind
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

/* Which kinds a given parking type will accept, which is the join that lets one
   council accept a vehicle registration for a visitor permit and refuse it for
   a resident permit. No rows for a type means "any active kind", so a council
   that does not care never has to fill this in. */
CREATE TABLE IF NOT EXISTS property.parking_type_document (
  permit_type_id   uuid NOT NULL REFERENCES property.permit_type(id) ON DELETE CASCADE,
  document_kind_id uuid NOT NULL REFERENCES property.parking_document_kind(id) ON DELETE CASCADE,
  /* Whether this one is REQUIRED rather than merely accepted. A carer permit
     cannot be assessed without the health provider's letter, and that is a
     different statement from "a licence is one of the things we accept". */
  is_required      boolean NOT NULL DEFAULT false,
  PRIMARY KEY (permit_type_id, document_kind_id)
);

-- ---------------------------------------------------------------------------
-- 8. THE PERMIT ITSELF
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.parking_permit (
  permit_id      uuid PRIMARY KEY REFERENCES property.permit(id) ON DELETE CASCADE,
  permit_type_id uuid NOT NULL REFERENCES property.permit_type(id),
  area_id        uuid REFERENCES property.parking_area(id) ON DELETE RESTRICT,
  /* THE HOUSEHOLD the entitlement was counted against. The property, because a
     dwelling is what a parking entitlement belongs to: two people at one
     address share one household's entitlement, which is the rule in every
     scheme and is unenforceable if the permit is counted against the person. */
  property_id    uuid REFERENCES property.property(id) ON DELETE SET NULL,
  /* WHICH ONE OF THE HOUSEHOLD'S PERMITS THIS IS. Kept as a number rather than
     derived, because the FEE DEPENDS ON IT: a council charging $81 for a
     household's first permit and $219 for its second has a permit whose
     sequence was recomputed later would be a permit whose price changed. */
  household_seq  integer NOT NULL DEFAULT 1,
  /* Whether a concession was applied, and on what basis, because a concession
     is a fee decision somebody has to be able to audit. */
  concession     boolean NOT NULL DEFAULT false,
  concession_basis text,
  verification_id uuid REFERENCES property.parking_verification(id) ON DELETE SET NULL,
  /* ---- THE TWO CODES, AND WHY THEY ARE NOT ONE --------------------------
     display_code is PUBLIC. It is printed large on the resident's digital
     permit and on anything the council posts, it goes on an infringement, and
     a resident reads it down the phone. It identifies the permit and proves
     nothing.

     check_code is the one a ranger's screen will confirm. It is separate
     because the display code is, by design, seen by everybody who walks past a
     windscreen: a scheme where the number on the permit is also the secret that
     validates it can be defeated by a photograph. The ranger's lookup is by
     PLATE and is authenticated as staff; the check code exists for the case
     where a resident shows a permit on a phone and an officer has no signal. */
  display_code   text UNIQUE NOT NULL,
  check_code     text NOT NULL,
  /* A permit can be suspended without being cancelled: a resident who has let
     a parking space become available is not entitled to USE the permit, which
     is the published wording, and that is not the same as the permit never having
     existed. The reason is shown to the resident. */
  suspended_at   timestamptz,
  suspended_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_permit_seq_chk CHECK (household_seq BETWEEN 1 AND 99),
  CONSTRAINT parking_permit_suspend_chk
    CHECK ((suspended_at IS NULL) = (suspended_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_parking_permit_area ON property.parking_permit (area_id);
CREATE INDEX IF NOT EXISTS idx_parking_permit_property ON property.parking_permit (property_id);
CREATE INDEX IF NOT EXISTS idx_parking_permit_type ON property.parking_permit (permit_type_id);

DROP TRIGGER IF EXISTS trg_parking_permit_ts ON property.parking_permit;
CREATE TRIGGER trg_parking_permit_ts BEFORE INSERT OR UPDATE ON property.parking_permit
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON COLUMN property.parking_permit.household_seq IS
  'Which of the household''s permits this is. Stored rather than derived because the fee depends on it: a council charging more for a second permit than a first cannot have a permit whose sequence, and therefore price, is recomputed later.';

-- ---------------------------------------------------------------------------
-- 9. WHICH VEHICLE, AND WHEN IT CHANGED
-- ---------------------------------------------------------------------------
/* A row per vehicle per period, so a change is recorded rather than
 * overwritten. `valid_to` null means current.
 *
 * THE RANGER'S QUESTION IS "was this plate covered AT THE MOMENT I LOOKED",
 * and on a contested infringement it becomes "was it covered at 2.15pm last
 * Tuesday". Only a dated link can answer the second one, and the second one is
 * the one that goes to court. */
CREATE TABLE IF NOT EXISTS property.parking_permit_vehicle (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_id  uuid NOT NULL REFERENCES property.permit(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL REFERENCES property.parking_vehicle(id) ON DELETE RESTRICT,
  valid_from date NOT NULL DEFAULT current_date,
  valid_to   date,
  /* Why it changed, so "sold the car" and "corrected a typo" are different
     events in the history rather than one unexplained swap. */
  change_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_permit_vehicle_dates_chk CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX IF NOT EXISTS idx_parking_permit_vehicle_permit
  ON property.parking_permit_vehicle (permit_id, valid_to NULLS FIRST);
/* THE INDEX THE RANGER'S CHECK RUNS ON, and the only one in this migration that
   is about response time rather than correctness: an officer at the kerb is
   waiting, on a phone, on mobile data. */
CREATE INDEX IF NOT EXISTS idx_parking_permit_vehicle_current
  ON property.parking_permit_vehicle (vehicle_id) WHERE valid_to IS NULL;

DROP TRIGGER IF EXISTS trg_parking_permit_vehicle_ts ON property.parking_permit_vehicle;
CREATE TRIGGER trg_parking_permit_vehicle_ts BEFORE INSERT OR UPDATE ON property.parking_permit_vehicle
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- ---------------------------------------------------------------------------
-- 10. VISITOR PASSES: a quota, and a day that was actually activated
-- ---------------------------------------------------------------------------
/* =============================================================================
 * REPLACING THE SCRATCH CARD, which is the single biggest improvement available
 * in this whole module.
 *
 * A scratch-card visitor permit cannot be checked by anybody. A ranger looking
 * at one through a windscreen can see that a date has been rubbed off and
 * nothing else: not whether the card was issued to that property, not whether
 * it has been photocopied, not whether the same card is on three cars in three
 * streets. Councils know this and accept it because the alternative used to be
 * nothing.
 *
 * Here a day pass is ACTIVATED from the resident's app for a date and a plate,
 * and the activation is a row. Which means:
 *   • the ranger's plate check answers it, like any other permit;
 *   • the same pass cannot be on two cars, because activating it names one;
 *   • a photocopy is worth nothing, because the paper was never the permit;
 *   • the quota is counted by the database rather than by the resident's memory
 *     of how many they have scratched.
 *
 * THE BOOK IS STILL A PURCHASE. Councils sell these in lots (commonly 5, 10 and
 * 25, with 25 the yearly ceiling), and the money is the permit's fee ledger, so
 * a book is a permit of kind 'visitor' with a quota hanging off it.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.parking_visitor_book (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_id   uuid NOT NULL REFERENCES property.permit(id) ON DELETE CASCADE,
  property_id uuid REFERENCES property.property(id) ON DELETE SET NULL,
  area_id     uuid REFERENCES property.parking_area(id) ON DELETE RESTRICT,
  passes      integer NOT NULL,
  /* The entitlement period the passes count against. A council's conditions say
     "per financial year" while its page says "per year", and the two are not the
     same; the council sets the year that governs, and the label is stored so a
     resident is told which one their count is against. */
  period_label text NOT NULL,
  period_start date NOT NULL,
  period_end   date NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_visitor_book_passes_chk CHECK (passes BETWEEN 1 AND 500),
  CONSTRAINT parking_visitor_book_period_chk CHECK (period_end > period_start)
);
CREATE INDEX IF NOT EXISTS idx_parking_visitor_book_property
  ON property.parking_visitor_book (property_id, period_start);

DROP TRIGGER IF EXISTS trg_parking_visitor_book_ts ON property.parking_visitor_book;
CREATE TRIGGER trg_parking_visitor_book_ts BEFORE INSERT OR UPDATE ON property.parking_visitor_book
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

CREATE TABLE IF NOT EXISTS property.parking_visitor_day (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  book_id    uuid NOT NULL REFERENCES property.parking_visitor_book(id) ON DELETE CASCADE,
  use_date   date NOT NULL,
  /* The plate the day was activated for. Nullable because a council may run the
     scheme without one, and a resident whose visitor has not arrived yet cannot
     know it. A day with no plate is valid for any vehicle at that address on
     that date, which is what a scratch card was, and the ranger's answer says
     which of the two it is rather than pretending they are the same. */
  plate      text,
  plate_key  text,
  /* The activation itself: when, and by whom. `activated_by_resident` separates
     a resident activating from their own app from an officer doing it at the
     counter for somebody who does not use the app, because a scheme that only
     works for people with a smartphone is not a scheme a council can run. */
  activated_at timestamptz NOT NULL DEFAULT now(),
  activated_by_resident boolean NOT NULL DEFAULT true,
  activated_by uuid REFERENCES platform.app_user(id),
  /* Cancelled rather than deleted, and only on the same day: a resident whose
     visitor cancelled gets the pass back, and the row stays so the count can be
     explained. A pass cancelled after the day it was for would be a pass used
     and then returned. */
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_visitor_day_plate_chk
    CHECK ((plate IS NULL) = (plate_key IS NULL))
);
/* ONE ACTIVE DAY PER BOOK PER DATE, which is the rule that makes the quota
   real: without it a resident could activate the same date twenty times and
   spend one pass, or spend twenty on one day by accident. Partial on
   `cancelled_at IS NULL` so a cancelled day does not block re-activating the
   same date. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_parking_visitor_day
  ON property.parking_visitor_day (book_id, use_date) WHERE cancelled_at IS NULL;
/* The ranger's index again: a plate, on a date. */
CREATE INDEX IF NOT EXISTS idx_parking_visitor_day_plate
  ON property.parking_visitor_day (plate_key, use_date) WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_parking_visitor_day_date
  ON property.parking_visitor_day (use_date) WHERE cancelled_at IS NULL;

DROP TRIGGER IF EXISTS trg_parking_visitor_day_ts ON property.parking_visitor_day;
CREATE TRIGGER trg_parking_visitor_day_ts BEFORE INSERT OR UPDATE ON property.parking_visitor_day
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON TABLE property.parking_visitor_day IS
  'One visitor day pass, activated for a date and usually a plate. This is what replaces a scratch card: a scratched card tells a ranger only that a date has been rubbed off, while an activated day is a row the plate check can answer, cannot be photocopied, and cannot be on two cars at once.';

-- ---------------------------------------------------------------------------
-- 11. EVERY CHECK A RANGER MAKES
-- ---------------------------------------------------------------------------
/* =============================================================================
 * AN ENFORCEMENT TOOL THAT CANNOT SAY WHO CHECKED WHAT IS NOT EVIDENCE.
 *
 * This is the table a contested infringement is decided on. Somebody says "I had
 * a valid permit"; the council has to be able to say what its own system
 * answered, to which officer, at what time, about which plate, in which area.
 * Reconstructing that from the permit record is not the same thing, because the
 * permit may have changed since.
 *
 * So the ANSWER is stored, not just the question: `outcome` and `detail` are
 * what the officer was shown. A permit later cancelled does not retroactively
 * make the officer's screen have said something else.
 *
 * It is also the table that makes misuse of the lookup visible. A plate check
 * returns nothing about a person, by design (see parking.service.ts), but the
 * fact of checking is itself worth recording: four hundred lookups of one plate
 * is a pattern a council should be able to see.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.parking_check (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plate      text NOT NULL,
  plate_key  text NOT NULL,
  plate_state text,
  /* Where the officer said they were. Nullable because a check made from a
     desk has no area, and recording a guess would be worse than recording
     nothing. */
  area_id    uuid REFERENCES property.parking_area(id) ON DELETE SET NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  checked_by uuid REFERENCES platform.app_user(id),
  outcome    text NOT NULL,
  /* The sentence the officer was shown, kept verbatim. */
  detail     text,
  /* The permit that answered, where one did. ON DELETE SET NULL rather than
     cascade: the check happened whether or not the permit survives. */
  permit_id  uuid REFERENCES property.permit(id) ON DELETE SET NULL,
  visitor_day_id uuid REFERENCES property.parking_visitor_day(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_check_outcome_chk
    CHECK (outcome IN ('valid', 'valid_visitor', 'wrong_area', 'expired', 'suspended', 'not_found'))
);
CREATE INDEX IF NOT EXISTS idx_parking_check_plate ON property.parking_check (plate_key, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_parking_check_when ON property.parking_check (checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_parking_check_officer ON property.parking_check (checked_by, checked_at DESC);

COMMENT ON TABLE property.parking_check IS
  'Every plate a ranger has checked, where, when, by whom, and WHAT THE SYSTEM ANSWERED at that moment. The answer is stored rather than recomputed, because a contested infringement turns on what the officer was shown and the permit may have changed since.';
