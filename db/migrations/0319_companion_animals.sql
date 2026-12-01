-- =============================================================================
-- 0319_companion_animals.sql — COMPANION ANIMALS, beyond the dangerous dog.
--
-- What this council had was a property-linked note saying a dangerous dog lived
-- at an address. What the Companion Animals Act 1998 (NSW) actually puts on a
-- council is four registers and a cycle, and three of the four did not exist:
--
--   1. THE ANIMAL, for its life. Every cat and dog in the area has to be
--      IDENTIFIED (microchipped) and then REGISTERED, and the two are different
--      acts with different deadlines. The animal outlives the address it was
--      registered at, outlives the owner it was registered to, and keeps its
--      microchip number through both. So it is a record of its own, not a column
--      on a property.
--
--   2. THE REGISTRATION. Lifetime for most animals, and an ANNUAL PERMIT on top
--      for the three cases the 2020 amendments added: a cat not desexed by four
--      months, a dangerous dog, and a restricted dog. One of those expires and
--      the other does not, which is the whole reason this is a table with a
--      nullable expiry rather than two tables or a date on the animal.
--
--   3. THE POUND CYCLE, which is the part a council is audited on and the part
--      that was missing entirely: seizure, impounding, the statutory holding
--      period, notifying the owner, and then exactly one of reclaimed, rehomed,
--      transferred, euthanased, died or escaped. The holding period is not a
--      council policy — it is 7 days for an animal that cannot be identified and
--      14 for one that can, and getting it wrong in the short direction means an
--      animal was destroyed while its owner was still entitled to claim it.
--
--   4. THE ATTACK, which is where a declaration comes from. A dangerous dog
--      declaration that appears with no incident behind it is a declaration the
--      council cannot defend on appeal.
--
-- =============================================================================
-- WHY property.dangerous_dog IS EXTENDED AND NOT REPLACED
-- =============================================================================
-- It is tempting to build a clean `animal_declaration` table and leave the old
-- one behind. That would have produced TWO answers to "is there a dangerous dog
-- at this address" — the property action menu reading one table and the register
-- reading the other — which is the defect this product spends most of its
-- comments avoiding. There is one declaration register, and it is this one.
--
-- So the existing table gains the statutory shape it never had: the notice of
-- intention and the period to object, who declared it and on what grounds, the
-- control requirements the Act imposes, the revocation, and the appeal. And it
-- gains `animal_id`, so a declaration is about an animal on the register rather
-- than about a name typed at a property.
--
-- ITS NAME IS KEPT. The table already held menacing and restricted declarations
-- in `declaration_type`, so the name was already narrower than the contents;
-- renaming it would churn the property action menu, the cascade-safety decision
-- in 0243, the low-code permission map and a demo seed for a cosmetic gain.
-- Every row that was in it carries forward, and every existing route over it
-- keeps working.
--
-- =============================================================================
-- WHAT IS DELIBERATELY NOT HERE
-- =============================================================================
-- THE NSW COMPANION ANIMALS REGISTER (CAR). A council transacts on the CAR
-- through the Office of Local Government's own system, with its own credential.
-- This module prepares what a lodgement needs and records that a named officer
-- made it, with the reference that came back. It transmits nothing, the screens
-- say so in those words, and there is no column anywhere that could be mistaken
-- for a receipt from the OLG.
--
-- A VETERINARY RECORD. A council is not the animal's vet. What is kept is the
-- fact of a desexing certificate and of veterinary advice where the Act turns on
-- it (an animal euthanased inside its holding period), not a clinical history.
-- =============================================================================

-- Numbering. Both of these are quoted on the telephone and printed on a notice,
-- so they are real numbers from the shared generator rather than uuids.
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('ANIMAL_NUMBER',  'Companion Animal Number', 'CA', 1, 6),
  ('IMPOUND_NUMBER', 'Impounding Number',       'IMP', 1, 6)
ON CONFLICT (code) DO NOTHING;

/* A fee module of its own, so the registration categories do not land in
   "General". `animals` already exists in property.fee_module (migration 0169,
   "Companion Animals"), so there is nothing to add: the fees seeded for this
   module use that code. */

-- ---------------------------------------------------------------------------
-- 1. THE ANIMAL
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * IDENTIFICATION AND REGISTRATION ARE TWO DIFFERENT FACTS, and keeping them in
 * two sets of columns is the point of this table rather than an accident of it.
 *
 * An animal is IDENTIFIED when a microchip is implanted and the implanter's
 * details are recorded — by 12 weeks of age, or at the point of sale, whichever
 * comes first. It is REGISTERED later, by 6 months, and the registration is a
 * row in the table below. A council asked "is this dog registered" is being
 * asked the second question; a council asked "whose dog is this" at the pound
 * is being asked the first. An animal can be identified and unregistered, which
 * is the single commonest state a ranger meets, and a product that collapsed
 * the two could not record it.
 *
 * THE MICROCHIP NUMBER IS UNIQUE, and that is worth a word. It is a fifteen
 * digit number issued against an international scheme, so two animals on one
 * council's register sharing one is always a data error: either the same animal
 * was entered twice, or somebody mistyped. The constraint is deliberately not
 * deferred to a screen, because the duplicate that matters is the one created by
 * a bulk load at cutover.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.animal (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  animal_number     text UNIQUE NOT NULL,
  species           text NOT NULL DEFAULT 'dog',
  name              text,
  breed             text,
  breed_secondary   text,
  colour            text,
  markings          text,
  sex               text,
  /* DESEXING DECIDES THE FEE and, for a cat, decides whether an annual permit
     is needed at all. So it is three columns and not a boolean: whether, when,
     and the certificate the council relied on. */
  is_desexed        boolean NOT NULL DEFAULT false,
  desexed_date      date,
  desexing_certificate text,
  date_of_birth     date,
  dob_is_estimated  boolean NOT NULL DEFAULT false,
  /* ---- IDENTIFICATION (the microchip) ---------------------------------- */
  microchip_number  text,
  microchip_implanted_date date,
  microchip_implanter text,
  /* ---- WHOSE IT IS, AND WHERE IT IS KEPT -------------------------------
     The owner is the customer register, so an owner's animals are on their
     customer record beside their rates and their requests. The property is
     where the animal is KEPT, which is not always the owner's own address — a
     working dog on a farm the owner does not live at, an animal kept at a
     relative's while somebody is in hospital. Both are nullable because an
     animal in the pound has neither until it is identified. */
  customer_id       uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  property_id       uuid REFERENCES property.property(id) ON DELETE SET NULL,
  /* ---- THE CATEGORIES THAT CHANGE WHAT IS OWED AND WHAT IS ALLOWED ------
     Each of these is a statutory category rather than a label: a working dog on
     rural land is exempt from the registration fee, an assistance animal is
     exempt outright, a recognised breeder's animal pays a different fee, and a
     greyhound registered for racing is registered with the racing authority
     rather than here. */
  is_assistance     boolean NOT NULL DEFAULT false,
  is_working_dog    boolean NOT NULL DEFAULT false,
  is_breeder_animal boolean NOT NULL DEFAULT false,
  is_racing_greyhound boolean NOT NULL DEFAULT false,
  /* The CAR's own identification number for this animal, where the council has
     been given one. Recorded, never generated here. */
  car_number        text,
  status            text NOT NULL DEFAULT 'active',
  deceased_date     date,
  deceased_detail   text,
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT animal_species_chk CHECK (species IN ('dog','cat','other')),
  CONSTRAINT animal_sex_chk CHECK (sex IS NULL OR sex IN ('male','female','unknown')),
  CONSTRAINT animal_status_chk CHECK (status IN
    ('active','deceased','rehomed','transferred_out','missing','moved_away')),
  /* A desexed date with no desexing, or a desexing with neither a date nor a
     certificate, are both records an officer cannot answer for at a counter. */
  CONSTRAINT animal_desexed_chk CHECK (is_desexed OR (desexed_date IS NULL AND desexing_certificate IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_animal_microchip
  ON property.animal (microchip_number) WHERE microchip_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_animal_customer ON property.animal (customer_id);
CREATE INDEX IF NOT EXISTS idx_animal_property ON property.animal (property_id);
CREATE INDEX IF NOT EXISTS idx_animal_species ON property.animal (species) WHERE status = 'active';
DROP TRIGGER IF EXISTS trg_animal_ts ON property.animal;
CREATE TRIGGER trg_animal_ts BEFORE INSERT OR UPDATE ON property.animal
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_animal ON property.animal;
CREATE TRIGGER trg_audit_animal AFTER INSERT OR UPDATE OR DELETE ON property.animal
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

COMMENT ON COLUMN property.animal.microchip_number IS
  'The identification. Unique across the register because a microchip number is unique in the world: two animals sharing one is always a data error, usually from a cutover load.';

-- ---------------------------------------------------------------------------
-- 2. THE REGISTRATION, AND THE ANNUAL PERMIT
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * ONE TABLE, TWO INSTRUMENTS, AND A NULLABLE EXPIRY IS WHY.
 *
 * A lifetime registration does not expire. An annual permit does, and three
 * things need one: a cat not desexed by four months of age, a declared
 * dangerous dog, and a restricted dog. An animal can therefore hold both at
 * once, and a council's renewal work is entirely about the second.
 *
 * `expires_on` is NULL for a lifetime registration, which is the honest shape:
 * a sentinel far-future date would put a lifetime registration into every
 * expiry report ever written, and the first council to sort by it would see
 * twelve thousand animals expiring on the same day in 2099.
 *
 * THE MONEY IS A FEE CHARGE, like every other money in this product, so a
 * registration is receipted, part-payable and refundable through the one ledger
 * and shows on the resident's own payment screen.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.animal_registration (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  animal_id         uuid NOT NULL REFERENCES property.animal(id) ON DELETE CASCADE,
  kind              text NOT NULL DEFAULT 'lifetime',
  /* WHICH FEE CATEGORY the council charged under. Kept on the row rather than
     derived from the animal today, because the animal changes: a dog desexed
     next year does not make last year's entire-animal fee wrong. */
  category_code     text NOT NULL,
  fee_id            uuid REFERENCES property.fee(id) ON DELETE SET NULL,
  fee_charge_id     uuid REFERENCES property.fee_charge(id) ON DELETE SET NULL,
  amount            numeric(12,2) NOT NULL DEFAULT 0,
  starts_on         date NOT NULL DEFAULT current_date,
  /* NULL for a lifetime registration. See the note above. */
  expires_on        date,
  status            text NOT NULL DEFAULT 'active',
  cancelled_at      timestamptz,
  cancellation_reason text,
  /* THE LODGEMENT, WHICH THIS PRODUCT DOES NOT MAKE. Recorded: that a named
     officer entered it on the CAR, when, and the reference the OLG's system
     gave back. There is no transmission and no column that could pass for a
     receipt. */
  car_lodged_at     timestamptz,
  car_lodged_by     uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  car_reference     text,
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT animal_reg_kind_chk CHECK (kind IN ('lifetime','annual_permit')),
  CONSTRAINT animal_reg_status_chk CHECK (status IN ('active','expired','cancelled','superseded')),
  /* A lifetime registration with an expiry, or an annual permit without one,
     are both the wrong instrument recorded under the right name. */
  CONSTRAINT animal_reg_expiry_chk CHECK (
    (kind = 'lifetime' AND expires_on IS NULL) OR (kind = 'annual_permit' AND expires_on IS NOT NULL)),
  CONSTRAINT animal_reg_cancel_chk CHECK ((cancelled_at IS NULL) = (cancellation_reason IS NULL))
);
/* ONE LIVE LIFETIME REGISTRATION PER ANIMAL. A second one is a duplicate the
   council has charged twice for, and it is the error a cutover load makes. An
   annual permit is deliberately not covered: an animal holds one a year. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_animal_one_lifetime
  ON property.animal_registration (animal_id) WHERE kind = 'lifetime' AND status = 'active';
CREATE INDEX IF NOT EXISTS idx_animal_reg_animal ON property.animal_registration (animal_id);
CREATE INDEX IF NOT EXISTS idx_animal_reg_expiry ON property.animal_registration (expires_on)
  WHERE kind = 'annual_permit' AND status = 'active';
DROP TRIGGER IF EXISTS trg_animal_reg_ts ON property.animal_registration;
CREATE TRIGGER trg_animal_reg_ts BEFORE INSERT OR UPDATE ON property.animal_registration
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_animal_reg ON property.animal_registration;
CREATE TRIGGER trg_audit_animal_reg AFTER INSERT OR UPDATE OR DELETE ON property.animal_registration
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 3. THE DECLARATION — property.dangerous_dog, given the shape the Act needs
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * A DECLARATION IS A PROCESS, NOT A FLAG, and that is what these columns add.
 *
 * Under the Act a council does not simply declare a dog dangerous. It serves a
 * NOTICE OF INTENTION to declare, the owner has a period in which to object,
 * and only then is the declaration made. Once made it carries control
 * requirements the owner must satisfy: a compliant enclosure, a distinctive
 * collar, desexing within a stated time, and signage at the property. The owner
 * may appeal to the Local Court, and the council may revoke.
 *
 * Every one of those is a date somebody is entitled to rely on. A register that
 * holds only "declared: yes" cannot tell an owner when their objection period
 * closes, cannot tell an officer whether the enclosure has ever been inspected,
 * and cannot answer a court asking when the notice was served. So the dates are
 * here, and the service refuses to declare a dog whose objection period has not
 * closed.
 * ========================================================================= */
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS animal_id uuid
  REFERENCES property.animal(id) ON DELETE SET NULL;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS stage text NOT NULL DEFAULT 'declared';
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS intention_served_at date;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS objection_closes_on date;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS objection_received_at date;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS objection_detail text;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS grounds text;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS declared_by uuid
  REFERENCES platform.app_user(id) ON DELETE SET NULL;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS revoked_at date;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS revocation_reason text;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS appeal_lodged_at date;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS appeal_outcome text;
-- The control requirements, each one a thing an officer checks on site.
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS enclosure_required boolean NOT NULL DEFAULT true;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS enclosure_compliant boolean;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS enclosure_inspected_on date;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS collar_issued_on date;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS signage_displayed boolean;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS desexing_required_by date;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS car_lodged_at timestamptz;
ALTER TABLE property.dangerous_dog ADD COLUMN IF NOT EXISTS car_reference text;

/* The stage vocabulary. `declared` is the default so that every row already in
   the table keeps meaning exactly what it meant: it was a declaration. */
ALTER TABLE property.dangerous_dog DROP CONSTRAINT IF EXISTS dangerous_dog_stage_chk;
ALTER TABLE property.dangerous_dog ADD CONSTRAINT dangerous_dog_stage_chk
  CHECK (stage IN ('notice_of_intention','declared','revoked','lapsed','set_aside'));
ALTER TABLE property.dangerous_dog DROP CONSTRAINT IF EXISTS dangerous_dog_revoked_chk;
ALTER TABLE property.dangerous_dog ADD CONSTRAINT dangerous_dog_revoked_chk
  CHECK ((revoked_at IS NULL) = (revocation_reason IS NULL));
CREATE INDEX IF NOT EXISTS idx_dangerous_dog_animal ON property.dangerous_dog (animal_id);
CREATE INDEX IF NOT EXISTS idx_dangerous_dog_stage ON property.dangerous_dog (stage);

/* ---- EVERY DECLARATION ALREADY IN THE REGISTER GETS AN ANIMAL -------------
 * The rows that are there were typed at a property with a name, a breed and
 * often a microchip number, and from this delivery a declaration is about an
 * animal on the register. So each one is given one, with the microchip number
 * carried across where there was one, and the declaration is pointed at it.
 *
 * It is idempotent on `animal_id IS NULL`, so a re-run cannot create a second
 * animal for the same declaration. The number comes from the shared generator,
 * so these animals are numbered in the same series as the ones a council
 * enters tomorrow.
 *
 * A declaration whose microchip number is ALREADY on the register is linked to
 * that animal instead of creating a duplicate: the unique index would refuse
 * the insert, and the right answer is the animal that is already there.
 *
 * IT IS A FUNCTION RATHER THAN A ONE-OFF BLOCK, because the migrations run
 * before any data load. A council upgrading already has its declarations in the
 * table when this file runs, so the call at the bottom carries them. A fresh
 * install has an empty table here and its declarations arrive afterwards with
 * the sample data, so the data load calls the same function again. One piece of
 * logic with two callers, and neither can drift away from the other. */
CREATE OR REPLACE FUNCTION property.carry_declarations_onto_animals() RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE d record; newid uuid; existing uuid; n integer := 0;
BEGIN
  FOR d IN SELECT id, dog_name, breed, colour, microchip_number, property_id, notes
             FROM property.dangerous_dog WHERE animal_id IS NULL LOOP
    existing := NULL;
    IF d.microchip_number IS NOT NULL AND btrim(d.microchip_number) <> '' THEN
      SELECT a.id INTO existing FROM property.animal a
       WHERE a.microchip_number = btrim(d.microchip_number) LIMIT 1;
    END IF;
    IF existing IS NULL THEN
      INSERT INTO property.animal
        (animal_number, species, name, breed, colour, microchip_number, property_id, notes)
      VALUES (meta.next_sequence_value('ANIMAL_NUMBER'), 'dog', d.dog_name, d.breed, d.colour,
              NULLIF(btrim(COALESCE(d.microchip_number, '')), ''), d.property_id,
              'Created from the declaration register when the companion animals module arrived.')
      RETURNING id INTO newid;
      existing := newid;
    END IF;
    UPDATE property.dangerous_dog SET animal_id = existing WHERE id = d.id;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

SELECT property.carry_declarations_onto_animals();

-- ---------------------------------------------------------------------------
-- 4. THE ATTACK, AND THE NUISANCE
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * WHERE A DECLARATION COMES FROM, and the record a council is asked for when a
 * declaration is appealed.
 *
 * THE ANIMAL IS NULLABLE, deliberately and importantly. The commonest attack
 * report a council takes is about a dog nobody can identify: "a brown dog came
 * out of the house on the corner". An incident register that required an animal
 * could not hold the report that matters most, and the officer would either not
 * record it or would invent an animal to hang it on. So the description of the
 * animal is on the row, and the animal is attached if and when it is
 * identified.
 *
 * THE VICTIM IS THE PART TO BE CAREFUL WITH. A dog attack report names an
 * injured person and often a child, and in this product that means: the name
 * and the injuries are here because the council has to have them, the resident
 * portal never reads this table at all, and the resident erasure plan sweeps
 * the free text and de-identifies the row rather than destroying the council's
 * record of an attack.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.animal_incident (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  animal_id         uuid REFERENCES property.animal(id) ON DELETE SET NULL,
  kind              text NOT NULL,
  happened_at       timestamptz NOT NULL DEFAULT now(),
  reported_at       timestamptz NOT NULL DEFAULT now(),
  location_text     text,
  property_id       uuid REFERENCES property.property(id) ON DELETE SET NULL,
  /* The animal as described, for the case where it is not on the register. */
  animal_described  text,
  owner_described   text,
  /* Who was hurt. `victim_customer_id` where the person is on the register, and
     the name regardless, because the person who rings is often not a ratepayer. */
  victim_customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  victim_name       text,
  victim_is_animal  boolean NOT NULL DEFAULT false,
  injuries          text,
  medical_treatment text,
  description       text,
  /* What the council did. The declaration this led to, where it led to one, so
     the two are readable from either end. */
  declaration_id    uuid REFERENCES property.dangerous_dog(id) ON DELETE SET NULL,
  outcome           text,
  outcome_detail    text,
  closed_at         timestamptz,
  /* The attack report the Act requires a council to give the Office of Local
     Government. Recorded, not transmitted. */
  olg_reported_at   timestamptz,
  olg_reference     text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  CONSTRAINT animal_incident_kind_chk CHECK (kind IN
    ('attack_person','attack_animal','rush','nuisance_barking','nuisance_roaming','faeces','other')),
  CONSTRAINT animal_incident_outcome_chk CHECK (outcome IS NULL OR outcome IN
    ('no_action','warning','penalty_notice','declaration','seizure','court','referred','other'))
);
CREATE INDEX IF NOT EXISTS idx_animal_incident_animal ON property.animal_incident (animal_id);
CREATE INDEX IF NOT EXISTS idx_animal_incident_when ON property.animal_incident (happened_at);
CREATE INDEX IF NOT EXISTS idx_animal_incident_open ON property.animal_incident (reported_at) WHERE closed_at IS NULL;
DROP TRIGGER IF EXISTS trg_animal_incident_ts ON property.animal_incident;
CREATE TRIGGER trg_animal_incident_ts BEFORE INSERT OR UPDATE ON property.animal_incident
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_animal_incident ON property.animal_incident;
CREATE TRIGGER trg_audit_animal_incident AFTER INSERT OR UPDATE OR DELETE ON property.animal_incident
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 5. THE POUND
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * THE HOLDING PERIOD IS THE WHOLE REASON THIS TABLE EXISTS.
 *
 * An animal seized by a council is held before anything irreversible may be
 * done with it, and the period is not the council's to choose: it is SEVEN days
 * for an animal that cannot be identified and FOURTEEN for one that can, under
 * s.64 of the Act, running from the day the owner is given notice (or from
 * seizure, where no owner can be found to notify). Being wrong in the short
 * direction means an animal was rehomed or destroyed while its owner was still
 * entitled to claim it, and that is the single worst thing a council can do
 * with this module.
 *
 * So `holding_until` is COMPUTED by the service from the settings and the
 * identification, written on the row, and the outcome is refused before it.
 * One exception, which is the Act's and not a convenience: an animal may be
 * euthanased inside the period on veterinary advice, and recording that
 * requires the vet's name and what they advised.
 *
 * THE ANIMAL IS NULLABLE for the same reason as on an incident, and here it is
 * the normal case rather than the exception: most animals arrive at a pound
 * unidentified. The description, the species, the colour and the scanned
 * microchip number are all on the row, and the animal is attached when the scan
 * finds one or the owner comes in.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.animal_impound (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  impound_number    text UNIQUE NOT NULL,
  animal_id         uuid REFERENCES property.animal(id) ON DELETE SET NULL,
  /* The animal as it arrived, which is all a pound has for most of them. */
  species           text NOT NULL DEFAULT 'dog',
  breed             text,
  colour            text,
  sex               text,
  microchip_scanned text,
  description       text,
  /* ---- THE SEIZURE ----------------------------------------------------- */
  seized_at         timestamptz NOT NULL DEFAULT now(),
  seized_from       text,
  property_id       uuid REFERENCES property.property(id) ON DELETE SET NULL,
  reason            text NOT NULL DEFAULT 'roaming',
  officer_id        uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  officer_name      text,
  incident_id       uuid REFERENCES property.animal_incident(id) ON DELETE SET NULL,
  facility          text,
  /* ---- THE CLOCK -------------------------------------------------------
     `is_identified` is the fact that decides the period, recorded rather than
     inferred at read time: an animal identified on day six was not identified
     for the first five, and the period it was held under is a fact about the
     past. */
  is_identified     boolean NOT NULL DEFAULT false,
  identified_at     timestamptz,
  owner_notified_at timestamptz,
  notification_method text,
  holding_until     date,
  /* ---- THE END OF IT --------------------------------------------------- */
  outcome           text,
  outcome_at        timestamptz,
  outcome_detail    text,
  released_to       text,
  /* Euthanasia is three facts and the service requires all three: who
     authorised it, by what method, and why. An animal destroyed with no
     authoriser on the record is the entry an audit stops on. */
  euthanasia_reason text,
  euthanasia_authorised_by text,
  euthanasia_method text,
  /* Veterinary advice, which is the only lawful way past the holding period. */
  vet_advice        text,
  vet_name          text,
  /* The money. Release, daily maintenance and any veterinary cost, raised as
     fee charges like everything else and payable before release. */
  fee_charge_id     uuid REFERENCES property.fee_charge(id) ON DELETE SET NULL,
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT animal_impound_species_chk CHECK (species IN ('dog','cat','other')),
  CONSTRAINT animal_impound_reason_chk CHECK (reason IN
    ('roaming','attack','nuisance','surrendered','abandoned','unregistered','court_order','other')),
  CONSTRAINT animal_impound_outcome_chk CHECK (outcome IS NULL OR outcome IN
    ('reclaimed','rehomed','transferred','euthanased','died','escaped','released_no_fee')),
  CONSTRAINT animal_impound_outcome_at_chk CHECK ((outcome IS NULL) = (outcome_at IS NULL)),
  /* An outcome of euthanased with no reason and no authoriser is the record the
     Act's own reporting is built out of, so it cannot be written without them. */
  CONSTRAINT animal_impound_euth_chk CHECK (
    outcome IS DISTINCT FROM 'euthanased'
    OR (euthanasia_reason IS NOT NULL AND euthanasia_authorised_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_animal_impound_animal ON property.animal_impound (animal_id);
CREATE INDEX IF NOT EXISTS idx_animal_impound_open ON property.animal_impound (holding_until) WHERE outcome IS NULL;
CREATE INDEX IF NOT EXISTS idx_animal_impound_chip ON property.animal_impound (microchip_scanned);
DROP TRIGGER IF EXISTS trg_animal_impound_ts ON property.animal_impound;
CREATE TRIGGER trg_animal_impound_ts BEFORE INSERT OR UPDATE ON property.animal_impound
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_animal_impound ON property.animal_impound;
CREATE TRIGGER trg_audit_animal_impound AFTER INSERT OR UPDATE OR DELETE ON property.animal_impound
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

COMMENT ON COLUMN property.animal_impound.holding_until IS
  'The last day of the statutory holding period, computed when the animal is impounded and when it is identified. An outcome before this date is refused unless veterinary advice is recorded, which is the Act''s own exception.';

-- ---------------------------------------------------------------------------
-- 6. WHAT THE COUNCIL DID TO ONE ANIMAL, IN ORDER
-- ---------------------------------------------------------------------------
/* The audit trail answers "who changed what". This answers the question an
   officer is asked at the counter: what has happened to this animal. Both are
   kept because neither does the other's job. */
CREATE TABLE IF NOT EXISTS property.animal_event (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  animal_id         uuid NOT NULL REFERENCES property.animal(id) ON DELETE CASCADE,
  happened_at       timestamptz NOT NULL DEFAULT now(),
  kind              text NOT NULL,
  detail            text,
  officer_id        uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  officer_name      text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT animal_event_kind_chk CHECK (kind IN
    ('created','identified','registered','permit_issued','permit_renewed','permit_expired',
     'transferred','desexed','declared','intention_served','declaration_revoked',
     'impounded','reclaimed','rehomed','euthanased','incident','deceased','car_lodged','note'))
);
CREATE INDEX IF NOT EXISTS idx_animal_event ON property.animal_event (animal_id, happened_at);
DROP TRIGGER IF EXISTS trg_animal_event_ts ON property.animal_event;
CREATE TRIGGER trg_animal_event_ts BEFORE INSERT OR UPDATE ON property.animal_event
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- ---------------------------------------------------------------------------
-- 7. THE COUNCIL'S OWN SETTINGS
-- ---------------------------------------------------------------------------
/* Each of these is a decision a council makes or a figure the Act sets, and the
   two are not mixed: the holding periods default to the statutory 7 and 14 and
   the service refuses to go below them, while the pound's name, the reminder
   window and the annual permit's length are the council's. */
CREATE TABLE IF NOT EXISTS property.animal_settings (
  id                int PRIMARY KEY DEFAULT 1,
  /* s.64: 7 days for an animal that cannot be identified, 14 for one that can.
     A council may hold longer and may not hold less. */
  holding_days_unidentified integer NOT NULL DEFAULT 7,
  holding_days_identified   integer NOT NULL DEFAULT 14,
  /* How long an annual permit runs, and how many days before expiry a renewal
     reminder is prepared. Null means no reminder. */
  permit_months     integer NOT NULL DEFAULT 12,
  renewal_reminder_days integer DEFAULT 30,
  /* The pound, and who runs it. Named rather than assumed, because most NSW
     councils contract it to an animal welfare organisation. */
  pound_name        text,
  pound_address     text,
  pound_phone       text,
  /* The age by which a cat must be desexed before an annual permit is needed,
     and the age by which an animal must be registered. Both statutory, both
     editable because the Act has been amended before. */
  cat_desexing_age_months integer NOT NULL DEFAULT 4,
  registration_age_months integer NOT NULL DEFAULT 6,
  /* What the council tells a resident about the register it does not run. */
  car_wording       text,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT animal_settings_one_row CHECK (id = 1)
);
INSERT INTO property.animal_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
DROP TRIGGER IF EXISTS trg_audit_animal_settings ON property.animal_settings;
CREATE TRIGGER trg_audit_animal_settings
  AFTER INSERT OR UPDATE OR DELETE ON property.animal_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id');

-- ---------------------------------------------------------------------------
-- 8. THE PERMISSIONS
-- ---------------------------------------------------------------------------
/* THE LADDER PLUS THREE, and each of the three is an act somebody answers for
 * rather than a tier above the one below it.
 *
 *   animals.view / .edit / .delete   derived from @PermModule for every route
 *                                    that is an ordinary read or write: the
 *                                    register, the registrations, the renewals.
 *   animals.declare    serve a notice of intention, make a declaration, revoke
 *                      one. A declaration is a statutory decision with an
 *                      appeal to the Local Court attached, and it is delegated
 *                      by name under the council's instrument of delegation.
 *   animals.impound    seize an animal, record its identification, release it,
 *                      and decide its outcome. The outcome includes destroying
 *                      it, which is why this is not `.edit`.
 *   animals.config     the settings, including the holding periods.
 *
 * NONE OF THE THREE IS GRANTED TO ANY ROLE HERE, for the reason the penalty
 * notice migration gives: these are delegations, and a product that handed them
 * out because a role sounded about right would be deciding a council's
 * delegations for it. The READ goes to every role that can already see the
 * property register, because a declaration has always been reachable from a
 * property file and nobody should lose that on upgrade. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'animals.view')
 WHERE 'property.view' = ANY(permissions)
   AND NOT ('animals.view' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));
