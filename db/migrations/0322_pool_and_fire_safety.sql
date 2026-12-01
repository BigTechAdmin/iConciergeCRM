-- =============================================================================
-- 0322  POOL BARRIERS AND FIRE SAFETY STATEMENTS
--
-- Two registers in one module, and the reason they belong together is not that
-- they are both "compliance". It is this:
--
-- =============================================================================
-- THE COUNCIL DID NOT WRITE EITHER DOCUMENT
-- =============================================================================
-- A swimming pool certificate of compliance can be issued by the council OR by
-- a private certifier. An annual fire safety statement is issued by the OWNER,
-- on the assessment of an accredited practitioner the council has never met. In
-- both cases the council's register fills up with documents somebody else
-- wrote, and the council's real powers are exactly two: THE CLOCK, and THE
-- ORDER.
--
-- So both halves of this module are built around the clock and the signature.
-- Every instrument here records WHO signed it, in what capacity, and under what
-- accreditation, as a SNAPSHOT that is never refreshed, because "who told us
-- this pool was safe" is the first question asked after a drowning and "who
-- told us these sprinklers worked" is the first question asked after a fire.
-- A product that stored a foreign key to a certifier's current record would
-- answer that question with today's accreditation rather than the one in force
-- on the day.
--
-- =============================================================================
-- AND NOTHING IN THIS MIGRATION ASSERTS A FIGURE
-- =============================================================================
-- This is the strongest case in the product for the rule module 0320 set, and
-- the research is why. Five NSW council pool inspection programs and a law
-- firm's commentary were read side by side, and they disagree with each other
-- about: whether the multi-dwelling class is "more than two dwellings" or "two
-- or more"; whether caravan parks are in the mandatory class or excluded;
-- whether family day care is mandatory or discretionary; whether the pool depth
-- threshold is "greater than 300 mm" or "300 mm or more"; when the sale and
-- lease requirement started; and what the exemption categories and their dates
-- are. Not one of them states the inspection fee cap, the re-inspection
-- deadline, or a penalty amount.
--
-- The fire safety side is worse. The only government page read states that the
-- annual statement goes to the Commissioner of Fire and Rescue NSW under s 89
-- of the 2021 Regulation; two commercial guides read the same sections as
-- sending it to the council. Penalty figures for an overdue statement differ by
-- two orders of magnitude between two councils' own published pages.
--
-- So EVERY NUMBER IN THIS MODULE IS A COUNCIL SETTING: the validity period of a
-- certificate, the months in each class's cycle, the days an owner gets to fix
-- a defect, the assessment window, the fee, and every penalty. What ships is
-- the SHAPE, with the section numbers that could be pointed at on the public
-- record, and a CONFIRM tick on the reference data that goes onto a document
-- somebody relies on, exactly as the order catalogue has.
--
-- =============================================================================
-- THE SECTIONS THAT COULD BE POINTED AT, AND ARE THEREFORE SEEDED AS GUIDANCE
-- =============================================================================
-- Swimming Pools Act 1992 (NSW), from five councils' own published programs,
-- each of which cites them:
--   s 22B      the council must develop and adopt an inspection program;
--              s 22B(2) names the mandatory class: tourist and visitor
--              accommodation, and premises with more than two dwellings.
--   s 22A      an inspection is carried out by an authorised officer of the
--              council or by an accredited certifier.
--   s 22D      the certificate of compliance. s 22D(7): the details are
--              forwarded to the Director-General in the approved form.
--   s 22E      the certifier's notice where a pool does not comply: what does
--              not comply, what steps are needed, and whether there is a
--              significant risk.
--   s 22F      the council may charge a fee no greater than the prescribed
--              maximum; s 22F(3) a council inspection is carried out only by an
--              authorised officer.
--   s 23       a direction to the owner, which invalidates a certificate of
--              compliance.
--   s 23A      the council may enter, carry out the work and recover the
--              reasonable cost as a debt.
--   s 29A      a written complaint is to be investigated within 3 days.
--   s 428 LG Act 1993: the annual report carries the inspection numbers.
-- Every one of those is seeded as GUIDANCE TEXT on a reference row the council
-- confirms. None of them is printed on anything by this product.
--
-- Fire safety: the Environmental Planning and Assessment (Development
-- Certification and Fire Safety) Regulation 2021 is the instrument. s 89 (the
-- annual statement) and s 91 (the supplementary statement) are the only clause
-- numbers a government page could be read as stating, and the sources conflict
-- on who receives what, so NOTHING is seeded with a clause number here. What is
-- seeded is the fire safety schedule's own shape, which every source agrees on:
-- each essential measure, its standard of performance, and for a critical
-- measure an interval of less than twelve months.
--
-- =============================================================================
-- WHY TWO REGISTERS RATHER THAN ONE
-- =============================================================================
-- They are the same shape at a distance and different work up close. A pool
-- certificate is produced BY AN INSPECTION, which the council often does
-- itself; an annual fire safety statement is RECEIVED, and the council never
-- inspects anything. One table with a "kind" column would give both halves a
-- screen full of fields the other half never fills in, which is how a register
-- stops being used. They share the property link, the module switch, the fee
-- ledger, the orders link and the resident surface, and that is the right
-- amount of sharing.
--
-- Additive and idempotent.
-- =============================================================================

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('POOL_NUMBER', 'Pool Number', 'POOL', 1, 6),
  ('POOL_INSPECTION_NUMBER', 'Pool Inspection Number', 'PI', 1, 6),
  ('POOL_CERTIFICATE_NUMBER', 'Pool Certificate Number', 'PCC', 1, 6),
  ('FIRE_BUILDING_NUMBER', 'Fire Safety Building Number', 'FSB', 1, 6),
  ('FIRE_STATEMENT_NUMBER', 'Fire Safety Statement Number', 'FSS', 1, 6)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1. THE POOL CLASSES, WHICH DECIDE WHICH POOLS THE COUNCIL MUST VISIT
-- ---------------------------------------------------------------------------
/* One row per class of premises this council's adopted program distinguishes,
   with the months between program inspections.

   THE MONTHS ARE THE COUNCIL'S, and here that is not a stylistic choice. Two of
   these classes carry a mandatory cycle that every source agrees on and cites
   to s 22B(2); the rest are a council's own priorities, and the five programs
   read while this was built put them in different orders and disagree about
   which classes are in the mandatory set at all. A class with NO months is a
   class the council inspects on request or on complaint, which is what most of
   a program actually is, and a pool in such a class never becomes due.

   `statutory_basis` is free text and is the council's own citation, not this
   product's. `confirmed_at` is the tick: a class cannot be used in the program
   until somebody at the council has read its own adopted program and said this
   row matches it. Same decision as the order catalogue in 0320, and reached for
   the same reason: the class decides which pools get visited, and getting it
   wrong means a pool at a block of flats that nobody goes to. */
CREATE TABLE IF NOT EXISTS property.pool_class (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE,
  name             text NOT NULL,
  /* NULL means "on request or on complaint only": no cycle, never becomes due,
   *  and the worklist reports those pools as a group of their own rather than
   *  hiding them. Same rule as property.premises_risk_class. */
  inspection_months integer,
  /* TRUE only where the council has satisfied itself the class is one the Act
   *  requires it to inspect. Nothing ships true. */
  is_mandatory     boolean NOT NULL DEFAULT false,
  statutory_basis  text,
  guidance         text,
  confirmed_at     timestamptz,
  confirmed_by     uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  confirmed_by_name text,
  is_active        boolean NOT NULL DEFAULT true,
  seq              integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pool_class_months_chk
    CHECK (inspection_months IS NULL OR inspection_months BETWEEN 1 AND 240),
  CONSTRAINT pool_class_confirmed_chk
    CHECK (confirmed_at IS NULL OR btrim(COALESCE(confirmed_by_name, '')) <> '')
);
DROP TRIGGER IF EXISTS trg_pool_class_ts ON property.pool_class;
CREATE TRIGGER trg_pool_class_ts BEFORE INSERT OR UPDATE ON property.pool_class
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_pool_class ON property.pool_class;
CREATE TRIGGER trg_audit_pool_class AFTER INSERT OR UPDATE OR DELETE ON property.pool_class
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 2. THE POOL
-- ---------------------------------------------------------------------------
/* One row per pool, spa pool or swim spa, at a property.

   THE STATE REGISTER IS SOMEBODY ELSE'S. Registration is the OWNER'S duty, on
   the NSW Swimming Pool Register, and this product neither registers a pool nor
   reads that register: it records the registration number the owner gave the
   council and the date it was given. A certificate of compliance cannot be
   issued for an unregistered pool, which is the one place the council's own work
   depends on the state register, and the module refuses it rather than assuming.

   THE EXEMPTION IS A DECISION AND IT HAS ITS OWN PERMISSION. s 22 lets a council
   exempt a pool where a barrier is impracticable or unreasonable. It is the one
   decision in this module that says a pool may lawfully stay as it is, it is the
   decision that gets looked at after a drowning, and the grounds are kept in the
   words they were written in. */
CREATE TABLE IF NOT EXISTS property.pool (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pool_number      text NOT NULL UNIQUE,
  property_id      uuid REFERENCES property.property(id) ON DELETE SET NULL,
  /* Typed where there is no property on the register: a pool at a caravan park
   *  site or on land the council has not rated yet is still a pool. */
  address_text     text,
  customer_id      uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  owner_name       text,
  /* What the owner gave the council off their own certificate of registration.
   *  Not validated against anything, because this product does not talk to the
   *  state register, and a product that silently accepted a made-up number
   *  would be worse than one that records what it was told. */
  state_register_ref text,
  registered_on    date,
  /* in_ground | above_ground | indoor | spa_pool | swim_spa | portable | other */
  pool_kind        text NOT NULL DEFAULT 'in_ground',
  /* What the barrier actually is, in the officer's words. Free text on purpose:
   *  "the boundary fence on the eastern side plus a child-resistant door from
   *  the laundry" is the answer, and no enumeration holds it. */
  barrier_detail   text,
  pool_class_id    uuid REFERENCES property.pool_class(id) ON DELETE SET NULL,
  /* active | filled_in | removed | not_a_pool | demolished */
  status           text NOT NULL DEFAULT 'active',
  /* The day it stopped being a pool, which is what the retention of the whole
   *  file runs from, on the same reasoning as a premises closing in 0321. */
  ceased_on        date,
  inspection_months_override integer,
  next_due_on      date,
  /* ---- WHAT THE OLD SYSTEM SAID, AND WHY IT IS NOT A CERTIFICATE ---------
   *
   * A council coming off another product has a pool register with a certificate
   * expiry date in a column and, very often, no scan of the certificate
   * anywhere a loader can reach. Two bad answers are available. Load nothing,
   * and every pool in the area falls due on the day the council goes live: the
   * worklist opens with two thousand overdue rows and the team concludes the
   * programme is broken. Or MINT AN INSPECTION AND A CERTIFICATE from the date,
   * which asserts that a named officer stood at a gate on a day and found it
   * self-latching, out of a spreadsheet cell.
   *
   * So the date is carried HERE instead, in two columns whose names say exactly
   * what they are: hearsay from the previous system. `pool_next_due()` reads
   * them as a fallback, so the programme picks up where the old one left off,
   * and NOTHING ELSE TREATS THEM AS A CERTIFICATE. The sale check reports them
   * as what the old system recorded and says the council does not hold the
   * document; the register shows them as a legacy date; and the first real
   * inspection supersedes them for ever, because a real certificate outranks a
   * remembered one. */
  legacy_certificate_expires_on date,
  legacy_last_inspected_on date,
  exempt_at        timestamptz,
  exempt_by        uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  exempt_by_name   text,
  exemption_grounds text,
  exemption_review_on date,
  notes            text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pool_kind_chk CHECK (pool_kind IN
    ('in_ground', 'above_ground', 'indoor', 'spa_pool', 'swim_spa', 'portable', 'other')),
  CONSTRAINT pool_status_chk CHECK (status IN
    ('active', 'filled_in', 'removed', 'not_a_pool', 'demolished')),
  CONSTRAINT pool_where_chk
    CHECK (property_id IS NOT NULL OR btrim(COALESCE(address_text, '')) <> ''),
  CONSTRAINT pool_months_chk
    CHECK (inspection_months_override IS NULL OR inspection_months_override BETWEEN 1 AND 240),
  /* A pool that has gone has a date, and a pool that has a date has gone. Same
   *  pairing as property.premises, and for the same reason: the date is the
   *  retention clock and a closure with no date is a file with none. */
  CONSTRAINT pool_ceased_chk
    CHECK ((status IN ('active')) = (ceased_on IS NULL)),
  /* AN EXEMPTION WITHOUT GROUNDS IS NOT AN EXEMPTION. It is the decision that
   *  gets looked at after a drowning, and "exempt, no reason recorded" is not an
   *  answer anybody can give. */
  CONSTRAINT pool_exemption_chk
    CHECK (exempt_at IS NULL OR (btrim(COALESCE(exemption_grounds, '')) <> ''
                                 AND btrim(COALESCE(exempt_by_name, '')) <> ''))
);
CREATE INDEX IF NOT EXISTS ix_pool_property ON property.pool(property_id);
CREATE INDEX IF NOT EXISTS ix_pool_customer ON property.pool(customer_id);
CREATE INDEX IF NOT EXISTS ix_pool_due ON property.pool(next_due_on) WHERE status = 'active';
DROP TRIGGER IF EXISTS trg_pool_ts ON property.pool;
CREATE TRIGGER trg_pool_ts BEFORE INSERT OR UPDATE ON property.pool
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_pool ON property.pool;
CREATE TRIGGER trg_audit_pool AFTER INSERT OR UPDATE OR DELETE ON property.pool
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 3. THE INSPECTION, WHICH IS ALSO THE CERTIFICATE
-- ---------------------------------------------------------------------------
/* ONE ROW, NOT TWO. A certificate of compliance is not a separate act from the
   inspection that produced it: the inspection either results in a certificate of
   compliance or in a notice of non-compliance, and both are the outcome of one
   visit on one day. Two tables would let a council hold a certificate with no
   inspection behind it, which is the state that cannot be defended.

   AND IT HOLDS A CERTIFIER'S INSPECTION TOO. A private certifier inspects and
   issues, and then forwards the notice to the council, and from that moment the
   council's register has to carry it or the council does not know the pool was
   looked at. `issued_by` says which, and `certifier_name` with
   `certifier_accreditation` is the snapshot described in the header.

   `could_not_inspect` IS NOT NON-COMPLIANCE. An officer who could not get into
   the back yard found nothing, and recording that as a failure would put a
   notice on a pool that may be perfectly safe. Same decision as the order
   inspection in 0320. */
CREATE TABLE IF NOT EXISTS property.pool_inspection (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_number text NOT NULL UNIQUE,
  pool_id          uuid NOT NULL REFERENCES property.pool(id) ON DELETE CASCADE,
  /* program | pre_sale | pre_lease | complaint | re_inspection | request |
   *  follow_up. The reason matters: a pre-sale inspection is one the owner asked
   *  for and paid for and has its own turnaround, and a complaint inspection has
   *  its own clock. */
  reason           text NOT NULL DEFAULT 'program',
  inspected_on     date NOT NULL DEFAULT current_date,
  /* council | certifier */
  issued_by        text NOT NULL DEFAULT 'council',
  officer_id       uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  officer_name     text,
  certifier_name   text,
  certifier_accreditation text,
  /* SNAPSHOT of the owner as it stood on the day, for the reason in the header. */
  owner_name       text,
  present_name     text,
  /* complied | not_complied | could_not_inspect */
  outcome          text NOT NULL,
  /* The s 22E question, asked separately because the answer changes what happens
   *  next: a certifier forwards a significant-risk notice to the council
   *  immediately, and a new owner gets no grace period after a sale. */
  significant_risk boolean NOT NULL DEFAULT false,
  /* THE CERTIFICATE. A reference, a date issued, and a date it runs out. The
   *  expiry is COMPUTED from the council's own setting rather than hard-coded,
   *  for the reason in the header, and it is a real date here because unlike a
   *  food rating this instrument genuinely has a term. */
  certificate_number text UNIQUE,
  certificate_issued_at timestamptz,
  certificate_expires_on date,
  certificate_superseded_at timestamptz,
  certificate_superseded_by uuid REFERENCES property.pool_inspection(id) ON DELETE SET NULL,
  /* Why the certificate stopped being current, in the council's words. A
   *  direction under s 23 invalidates one, and that is not an expiry. */
  certificate_void_reason text,
  /* The notice on a non-compliance: when it was given to the owner, and when a
   *  certifier's copy reached the council. Both dates are asked for because the
   *  sources disagree about the forwarding period and a council has to be able
   *  to show what it received and when. */
  notice_given_at  timestamptz,
  notice_to_council_at timestamptz,
  rectify_by       date,
  /* What followed. Given and issued in their own modules; recorded here. */
  order_id         uuid REFERENCES property.regulatory_order(id) ON DELETE SET NULL,
  infringement_id  uuid REFERENCES property.infringement(id) ON DELETE SET NULL,
  fee_charge_id    uuid REFERENCES property.fee_charge(id) ON DELETE SET NULL,
  next_due_on      date,
  detail           text,
  notes            text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pool_inspection_reason_chk CHECK (reason IN
    ('program', 'pre_sale', 'pre_lease', 'complaint', 're_inspection', 'request', 'follow_up')),
  CONSTRAINT pool_inspection_by_chk CHECK (issued_by IN ('council', 'certifier')),
  CONSTRAINT pool_inspection_outcome_chk CHECK (outcome IN
    ('complied', 'not_complied', 'could_not_inspect')),
  /* A CERTIFICATE OF COMPLIANCE ONLY FOLLOWS A COMPLIANT INSPECTION. The one
   *  rule in this table that a screen must never be the only thing enforcing:
   *  a certificate on a pool a child can get into is the worst single record
   *  this product could hold. */
  CONSTRAINT pool_certificate_outcome_chk
    CHECK (certificate_issued_at IS NULL OR outcome = 'complied'),
  CONSTRAINT pool_certificate_dates_chk
    CHECK ((certificate_issued_at IS NULL) = (certificate_expires_on IS NULL)),
  CONSTRAINT pool_certificate_number_chk
    CHECK ((certificate_issued_at IS NULL) = (certificate_number IS NULL)),
  CONSTRAINT pool_certificate_superseded_chk
    CHECK (certificate_superseded_at IS NULL OR certificate_issued_at IS NOT NULL),
  /* A certifier's inspection names the certifier. An officer who was never
   *  there is not an answer to "who said this was safe". */
  CONSTRAINT pool_inspection_certifier_chk
    CHECK (issued_by <> 'certifier' OR btrim(COALESCE(certifier_name, '')) <> ''),
  /* A significant risk is a finding about a pool that does not comply. */
  CONSTRAINT pool_inspection_risk_chk
    CHECK (significant_risk = false OR outcome = 'not_complied')
);
CREATE INDEX IF NOT EXISTS ix_pool_inspection_pool ON property.pool_inspection(pool_id);
CREATE INDEX IF NOT EXISTS ix_pool_inspection_expiry
  ON property.pool_inspection(certificate_expires_on)
  WHERE certificate_issued_at IS NOT NULL AND certificate_superseded_at IS NULL;
/* ONE LIVE CERTIFICATE PER POOL, in the database rather than in the service.
   Partial and unique, so two current certificates of compliance for one pool are
   refused rather than remembered. 0321 learnt what this costs if the writes are
   ordered wrongly: supersede BEFORE issuing, never after. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_live_certificate
  ON property.pool_inspection (pool_id)
  WHERE certificate_issued_at IS NOT NULL AND certificate_superseded_at IS NULL;
DROP TRIGGER IF EXISTS trg_pool_inspection_ts ON property.pool_inspection;
CREATE TRIGGER trg_pool_inspection_ts BEFORE INSERT OR UPDATE ON property.pool_inspection
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_pool_inspection ON property.pool_inspection;
CREATE TRIGGER trg_audit_pool_inspection
  AFTER INSERT OR UPDATE OR DELETE ON property.pool_inspection
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 4. WHAT DID NOT COMPLY
-- ---------------------------------------------------------------------------
/* One row per matter on a notice of non-compliance. s 22E requires the notice to
   state what does not comply AND the steps needed, so both are columns and
   neither is optional: "the fence is non-compliant" is not a notice anybody can
   act on.

   A COMPLIANT INSPECTION HAS NO ROWS HERE, which is the same decision as the
   food inspection in 0321 and for the same reason: a clean pool is the commonest
   outcome of a day and should take one action. */
CREATE TABLE IF NOT EXISTS property.pool_defect (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_id    uuid NOT NULL REFERENCES property.pool_inspection(id) ON DELETE CASCADE,
  /* The part of the barrier it is about, in the council's own vocabulary:
   *  fence, gate, latch, hinge, climbable, boundary, window, door, cpr_sign,
   *  water_recirculation, other. Free text, for the reason barrier_detail is. */
  area             text NOT NULL,
  what_does_not_comply text NOT NULL,
  steps_required   text NOT NULL,
  is_significant   boolean NOT NULL DEFAULT false,
  rectify_by       date,
  rectified_on     date,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_pool_defect_inspection ON property.pool_defect(inspection_id);
DROP TRIGGER IF EXISTS trg_pool_defect_ts ON property.pool_defect;
CREATE TRIGGER trg_pool_defect_ts BEFORE INSERT OR UPDATE ON property.pool_defect
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_pool_defect ON property.pool_defect;
CREATE TRIGGER trg_audit_pool_defect AFTER INSERT OR UPDATE OR DELETE ON property.pool_defect
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 5. THE BUILDING WITH A FIRE SAFETY SCHEDULE
-- ---------------------------------------------------------------------------
/* The register of buildings that owe the council a fire safety statement.

   THE SCHEDULE IS WHAT PUTS A BUILDING ON THIS REGISTER, and that is why the
   source of it is a column rather than an assumption. A schedule comes into
   existence with a development consent for a change of use, a complying
   development certificate, a construction certificate, or a fire safety order,
   and a building whose schedule nobody can produce is a building whose statement
   nobody can assess. So the register records WHICH document created the schedule
   and its reference, and links the development application where there is one, so
   the records classification follows the application's.

   THE DUE DATE IS COMPUTED FROM THE LAST STATEMENT, not from a calendar date and
   not from the consent. That is the single most common thing to get wrong in this
   area: a council that ran everything off 1 July would make half its buildings
   overdue on the day it switched over, and a council that ran it off the consent
   would never catch up with a building that lodged late once. */
CREATE TABLE IF NOT EXISTS property.fire_safety_building (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_number  text NOT NULL UNIQUE,
  name             text NOT NULL,
  property_id      uuid REFERENCES property.property(id) ON DELETE SET NULL,
  address_text     text,
  customer_id      uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  owner_name       text,
  /* Who actually lodges, which at a strata building is almost never the owner.
   *  Recorded because the reminder goes to whoever lodges and the statement is
   *  still the owner's obligation. */
  managing_agent   text,
  agent_email      text,
  /* The Building Code of Australia class, as text. "2", "5", "9b", "1b". Not
   *  enumerated: the classes are the Code's and the Code changes. */
  building_class   text,
  /* development_consent | cdc | construction_certificate | fire_safety_order |
   *  undertaking | legacy */
  schedule_source  text NOT NULL DEFAULT 'development_consent',
  schedule_reference text,
  schedule_dated   date,
  da_id            uuid REFERENCES property.da_application(id) ON DELETE SET NULL,
  /* active | demolished | no_schedule | closed */
  status           text NOT NULL DEFAULT 'active',
  ceased_on        date,
  statement_due_on date,
  notes            text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fsb_source_chk CHECK (schedule_source IN
    ('development_consent', 'cdc', 'construction_certificate', 'fire_safety_order',
     'undertaking', 'legacy')),
  CONSTRAINT fsb_status_chk CHECK (status IN ('active', 'demolished', 'no_schedule', 'closed')),
  CONSTRAINT fsb_where_chk
    CHECK (property_id IS NOT NULL OR btrim(COALESCE(address_text, '')) <> ''),
  CONSTRAINT fsb_ceased_chk CHECK ((status = 'active') = (ceased_on IS NULL))
);
CREATE INDEX IF NOT EXISTS ix_fsb_property ON property.fire_safety_building(property_id);
CREATE INDEX IF NOT EXISTS ix_fsb_customer ON property.fire_safety_building(customer_id);
CREATE INDEX IF NOT EXISTS ix_fsb_due ON property.fire_safety_building(statement_due_on)
  WHERE status = 'active';
DROP TRIGGER IF EXISTS trg_fsb_ts ON property.fire_safety_building;
CREATE TRIGGER trg_fsb_ts BEFORE INSERT OR UPDATE ON property.fire_safety_building
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_fsb ON property.fire_safety_building;
CREATE TRIGGER trg_audit_fsb AFTER INSERT OR UPDATE OR DELETE ON property.fire_safety_building
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 6. THE SCHEDULE'S OWN ROWS
-- ---------------------------------------------------------------------------
/* One row per fire safety measure, with the STANDARD OF PERFORMANCE it has to
   meet. Both halves are the schedule: a statement certifies that each measure
   can perform to a standard no less than the one the schedule specifies, so a
   register holding the measures without the standards holds half a schedule and
   cannot support a statement at all.

   A CRITICAL MEASURE WITH AN INTERVAL UNDER TWELVE MONTHS IS WHAT MAKES A
   SUPPLEMENTARY STATEMENT NECESSARY, and that interval lives here rather than on
   the statement, because it is a property of the measure in the schedule. A
   building with one measure at six months owes two statements a year and one of
   them covers one measure. */
CREATE TABLE IF NOT EXISTS property.fire_safety_measure (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id      uuid NOT NULL REFERENCES property.fire_safety_building(id) ON DELETE CASCADE,
  measure          text NOT NULL,
  standard_of_performance text NOT NULL,
  is_critical      boolean NOT NULL DEFAULT false,
  /* NULL on an ordinary essential measure: it is covered by the annual
   *  statement. A figure under 12 is what brings a supplementary statement into
   *  existence. */
  supplementary_months integer,
  seq              integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fsm_supp_chk
    CHECK (supplementary_months IS NULL OR supplementary_months BETWEEN 1 AND 11),
  /* An interval shorter than a year belongs to a critical measure. A product
   *  that let an ordinary measure carry one would be inventing a statement
   *  nobody has to give. */
  CONSTRAINT fsm_supp_critical_chk
    CHECK (supplementary_months IS NULL OR is_critical = true)
);
CREATE INDEX IF NOT EXISTS ix_fsm_building ON property.fire_safety_measure(building_id);
DROP TRIGGER IF EXISTS trg_fsm_ts ON property.fire_safety_measure;
CREATE TRIGGER trg_fsm_ts BEFORE INSERT OR UPDATE ON property.fire_safety_measure
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_fsm ON property.fire_safety_measure;
CREATE TRIGGER trg_audit_fsm AFTER INSERT OR UPDATE OR DELETE ON property.fire_safety_measure
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 7. THE STATEMENT, WHICH THE COUNCIL RECEIVES AND DOES NOT WRITE
-- ---------------------------------------------------------------------------
/* What was lodged, by whom, on whose assessment, and when.

   THREE NAMES AND THEY ARE THREE DIFFERENT PEOPLE, which is the thing a product
   gets wrong by having one "signed by" field. The OWNER (or their agent) issues
   the statement and signs the declaration. The ACCREDITED PRACTITIONER assessed
   the measures and must not be the person who signs it. And the council's own
   officer RECEIVED it. All three are recorded, the practitioner's accreditation
   as a snapshot, for the reason in the header of this migration.

   THE ASSESSMENT WINDOW IS A DATE RANGE AND NOT A DURATION. A statement is given
   on the strength of an inspection carried out within a period before it, and the
   council's own setting says how long that period is. Storing the dates rather
   than "assessed recently" is what lets a council answer "was this assessed
   inside the window" two years later. */
CREATE TABLE IF NOT EXISTS property.fire_safety_statement (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_number text NOT NULL UNIQUE,
  building_id      uuid NOT NULL REFERENCES property.fire_safety_building(id) ON DELETE CASCADE,
  /* annual | supplementary */
  kind             text NOT NULL DEFAULT 'annual',
  /* The date on the statement itself, which is the date the twelve months runs
   *  from for the next one. */
  statement_date   date NOT NULL DEFAULT current_date,
  assessed_from    date,
  assessed_to      date,
  practitioner_name text,
  practitioner_accreditation text,
  practitioner_scheme text,
  signed_by_name   text,
  /* owner | agent | director | strata_committee | other */
  signed_capacity  text,
  received_at      timestamptz NOT NULL DEFAULT now(),
  /* portal | email | post | counter | nsw_planning_portal */
  received_how     text NOT NULL DEFAULT 'email',
  received_by      uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  received_by_name text,
  /* The copy that goes to Fire and Rescue NSW is the OWNER'S obligation and not
   *  the council's, and this product sends nothing anywhere. What is recorded is
   *  whether the owner has told the council they did it, and the reference they
   *  gave. A blank here is a question to ask, not a failure the council owns. */
  frnsw_copy_confirmed boolean NOT NULL DEFAULT false,
  frnsw_reference  text,
  displayed_confirmed boolean NOT NULL DEFAULT false,
  /* Whether the council accepted it. A statement that names fewer measures than
   *  the schedule, or was assessed outside the window, or was signed by the
   *  practitioner who assessed it, is one a council returns, and the register has
   *  to be able to say that it did. */
  accepted_at      timestamptz,
  accepted_by      uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  accepted_by_name text,
  returned_at      timestamptz,
  returned_reason  text,
  covers_to        date,
  order_id         uuid REFERENCES property.regulatory_order(id) ON DELETE SET NULL,
  infringement_id  uuid REFERENCES property.infringement(id) ON DELETE SET NULL,
  fee_charge_id    uuid REFERENCES property.fee_charge(id) ON DELETE SET NULL,
  detail           text,
  notes            text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fss_kind_chk CHECK (kind IN ('annual', 'supplementary')),
  CONSTRAINT fss_how_chk CHECK (received_how IN
    ('portal', 'email', 'post', 'counter', 'nsw_planning_portal')),
  CONSTRAINT fss_capacity_chk CHECK (signed_capacity IS NULL OR signed_capacity IN
    ('owner', 'agent', 'director', 'strata_committee', 'other')),
  CONSTRAINT fss_window_chk
    CHECK (assessed_from IS NULL OR assessed_to IS NULL OR assessed_to >= assessed_from),
  /* RETURNED WITH NO REASON IS NOT A DECISION. The owner is being told their
   *  statement is not accepted and has to be able to do something about it. */
  CONSTRAINT fss_returned_chk
    CHECK (returned_at IS NULL OR btrim(COALESCE(returned_reason, '')) <> ''),
  /* A statement is accepted or returned, never both. */
  CONSTRAINT fss_outcome_chk
    CHECK (accepted_at IS NULL OR returned_at IS NULL),
  CONSTRAINT fss_accepted_chk
    CHECK (accepted_at IS NULL OR btrim(COALESCE(accepted_by_name, '')) <> '')
);
CREATE INDEX IF NOT EXISTS ix_fss_building ON property.fire_safety_statement(building_id);
CREATE INDEX IF NOT EXISTS ix_fss_date ON property.fire_safety_statement(statement_date);
DROP TRIGGER IF EXISTS trg_fss_ts ON property.fire_safety_statement;
CREATE TRIGGER trg_fss_ts BEFORE INSERT OR UPDATE ON property.fire_safety_statement
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_fss ON property.fire_safety_statement;
CREATE TRIGGER trg_audit_fss AFTER INSERT OR UPDATE OR DELETE ON property.fire_safety_statement
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* WHICH MEASURES A SUPPLEMENTARY STATEMENT COVERED. Empty on an annual
   statement, which covers the whole schedule by definition. A supplementary
   statement that named no measure would be a statement about nothing, which the
   service refuses. */
CREATE TABLE IF NOT EXISTS property.fire_safety_statement_measure (
  statement_id     uuid NOT NULL REFERENCES property.fire_safety_statement(id) ON DELETE CASCADE,
  measure_id       uuid NOT NULL REFERENCES property.fire_safety_measure(id) ON DELETE CASCADE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (statement_id, measure_id)
);

-- ---------------------------------------------------------------------------
-- 8. THE HISTORY OF EACH FILE
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.pool_event (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pool_id          uuid NOT NULL REFERENCES property.pool(id) ON DELETE CASCADE,
  kind             text NOT NULL,
  detail           text,
  officer_id       uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  officer_name     text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_pool_event_pool ON property.pool_event(pool_id, created_at);
DROP TRIGGER IF EXISTS trg_pool_event_ts ON property.pool_event;
CREATE TRIGGER trg_pool_event_ts BEFORE INSERT OR UPDATE ON property.pool_event
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

CREATE TABLE IF NOT EXISTS property.fire_safety_event (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id      uuid NOT NULL REFERENCES property.fire_safety_building(id) ON DELETE CASCADE,
  kind             text NOT NULL,
  detail           text,
  officer_id       uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  officer_name     text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_fse_building ON property.fire_safety_event(building_id, created_at);
DROP TRIGGER IF EXISTS trg_fse_ts ON property.fire_safety_event;
CREATE TRIGGER trg_fse_ts BEFORE INSERT OR UPDATE ON property.fire_safety_event
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- ---------------------------------------------------------------------------
-- 9. THE SETTINGS, WHICH IS WHERE EVERY NUMBER IN THIS MODULE LIVES
-- ---------------------------------------------------------------------------
/* One row. Every figure here is the council's, and the defaults are the ones
   the published council programs agree on, with a comment where they do not.
   The two that ship EMPTY are the two that would be printed on a document. */
CREATE TABLE IF NOT EXISTS property.pool_fire_settings (
  id                      integer PRIMARY KEY DEFAULT 1,
  -- ---- the pool side ----
  /* How long a certificate of compliance runs for. Every source read agrees on
   *  three years from the date it was issued, and it is still a setting, because
   *  it is printed on the certificate and the Act is the authority for it. */
  certificate_months      integer NOT NULL DEFAULT 36,
  /* How old a relevant occupation certificate may be and still stand in for a
   *  certificate of compliance on a sale or a lease. The sources agree on three
   *  years. */
  occupation_certificate_months integer NOT NULL DEFAULT 36,
  /* The cycle for a pool whose class says nothing, on the same reasoning as the
   *  food module's default: unclassified is not the same as off the cycle. */
  default_inspection_months integer NOT NULL DEFAULT 36,
  /* How long the owner gets to put a non-compliance right before the council
   *  looks again. NOT ON THE PUBLIC RECORD anywhere that was read: the five
   *  programs name no period at all and one law firm's commentary describes a
   *  six-week figure that is a CERTIFIER'S FORWARDING period and not a deadline
   *  for the owner. So this is the council's own period and the default is the
   *  commonest practice rather than a rule. */
  rectify_days            integer NOT NULL DEFAULT 42,
  /* The grace a new owner gets after buying a property whose pool has a
   *  certificate of non-compliance. The sources agree on 90 days from
   *  completion, and agree there is NO grace where the certificate identifies a
   *  significant risk. */
  new_owner_days          integer NOT NULL DEFAULT 90,
  /* How long the council has to carry out an inspection somebody asked for
   *  before a sale. One program cites ten business days to the 2008 Regulation,
   *  which has since been remade, so this is a council service standard. */
  pre_sale_business_days  integer NOT NULL DEFAULT 10,
  /* The complaint clock. One program cites three days to s 29A. */
  complaint_days          integer NOT NULL DEFAULT 3,
  -- ---- the fire safety side ----
  /* Twelve months from the last statement. Every source agrees; it is a setting
   *  because it decides when a council starts chasing somebody. */
  statement_months        integer NOT NULL DEFAULT 12,
  /* How long before the statement date the assessment may have been done.
   *  Sources say three months for an annual statement and one month for a
   *  supplementary one. */
  annual_window_days      integer NOT NULL DEFAULT 90,
  supplementary_window_days integer NOT NULL DEFAULT 30,
  /* When the council starts reminding, and when it escalates. Entirely the
   *  council's, because no source read states either. */
  reminder_lead_days      integer NOT NULL DEFAULT 60,
  overdue_escalate_days   integer NOT NULL DEFAULT 28,
  /* Whether the council refuses a statement signed by the practitioner who
   *  assessed the measures. Every source says the two must be different people.
   *  It is a switch rather than a hard rule because a council that has been
   *  accepting them has a register full of statements it would otherwise have to
   *  reject retrospectively, and the right answer to that is a report rather
   *  than a refusal. */
  refuse_self_signed      boolean NOT NULL DEFAULT true,
  -- ---- the shared seams ----
  /* ON by default. Both halves of this module are about a document an owner has
   *  to produce, and an owner who can see what is owed and by when produces it. */
  portal_pools            boolean NOT NULL DEFAULT true,
  portal_fire_safety      boolean NOT NULL DEFAULT true,
  /* Whether an owner may LODGE a statement in the resident app. OFF by default,
   *  and this is the one default in the module worth explaining: a statement is a
   *  legal instrument with a practitioner's assessment behind it, most councils
   *  take it as a signed PDF, and a council that has not decided how it wants
   *  them should not have an app accepting them. */
  portal_lodgement        boolean NOT NULL DEFAULT false,
  /* THE TWO THAT SHIP EMPTY, because they would be printed. What the council
   *  says on a certificate about what it does and does not certify, and what it
   *  says to an owner whose statement is overdue. Wording this product invented
   *  would be wording a council had to defend. */
  certificate_wording     text,
  overdue_wording         text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pfs_single_row_chk CHECK (id = 1),
  CONSTRAINT pfs_cert_months_chk CHECK (certificate_months BETWEEN 1 AND 240),
  CONSTRAINT pfs_oc_months_chk CHECK (occupation_certificate_months BETWEEN 1 AND 240),
  CONSTRAINT pfs_default_months_chk CHECK (default_inspection_months BETWEEN 1 AND 240),
  CONSTRAINT pfs_rectify_chk CHECK (rectify_days BETWEEN 1 AND 365),
  CONSTRAINT pfs_new_owner_chk CHECK (new_owner_days BETWEEN 1 AND 365),
  CONSTRAINT pfs_presale_chk CHECK (pre_sale_business_days BETWEEN 1 AND 60),
  CONSTRAINT pfs_complaint_chk CHECK (complaint_days BETWEEN 1 AND 60),
  CONSTRAINT pfs_statement_months_chk CHECK (statement_months BETWEEN 1 AND 60),
  /* THE WINDOW CANNOT BE LONGER THAN THE CYCLE. An assessment window of fifteen
   *  months on a twelve-month statement would accept an assessment carried out
   *  before the previous statement, which is a statement about last year's
   *  building. The service checks this against the OTHER half read off the row,
   *  because a pair constraint that reaches the database answers with its own
   *  name instead of a sentence. */
  CONSTRAINT pfs_window_chk
    CHECK (annual_window_days BETWEEN 1 AND 365
           AND annual_window_days < statement_months * 31),
  CONSTRAINT pfs_supp_window_chk CHECK (supplementary_window_days BETWEEN 1 AND 180),
  CONSTRAINT pfs_lead_chk CHECK (reminder_lead_days BETWEEN 0 AND 365),
  CONSTRAINT pfs_escalate_chk CHECK (overdue_escalate_days BETWEEN 0 AND 365)
);
INSERT INTO property.pool_fire_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
DROP TRIGGER IF EXISTS trg_pfs_ts ON property.pool_fire_settings;
CREATE TRIGGER trg_pfs_ts BEFORE INSERT OR UPDATE ON property.pool_fire_settings
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_pfs ON property.pool_fire_settings;
CREATE TRIGGER trg_audit_pfs AFTER INSERT OR UPDATE OR DELETE ON property.pool_fire_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id');

-- ---------------------------------------------------------------------------
-- 10. WHEN EACH THING IS NEXT DUE, DECIDED IN ONE PLACE
-- ---------------------------------------------------------------------------
/* The same four-way rule as 0321's premises, and in the database for the same
   reason: four things move the date and one of them is a set-based update over
   every pool in a class.

   An override wins; a class WITH months gives the months; a class WITHOUT months
   means never due, which is what most of a pool program is; and no class at all
   falls back to the council's default, because unclassified is not the same as
   deliberately off the cycle.

   AND IT COUNTS FROM THE CERTIFICATE RATHER THAN FROM THE INSPECTION, which is
   the one difference from the food module and the right one. A pool with a
   current certificate of compliance is a pool the council does not visit: the
   next time it is due is when that certificate runs out. A pool with no
   certificate is due now. */
CREATE OR REPLACE FUNCTION property.pool_effective_months(p_pool uuid)
RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT CASE
           WHEN p.inspection_months_override IS NOT NULL THEN p.inspection_months_override
           WHEN p.pool_class_id IS NULL
             THEN (SELECT s.default_inspection_months FROM property.pool_fire_settings s WHERE s.id = 1)
           ELSE pc.inspection_months
         END
    FROM property.pool p
    LEFT JOIN property.pool_class pc ON pc.id = p.pool_class_id
   WHERE p.id = p_pool
$$;

CREATE OR REPLACE FUNCTION property.pool_next_due(p_pool uuid)
RETURNS date LANGUAGE sql STABLE AS $$
  SELECT CASE
           /* A pool that has been filled in, removed or found never to have been
              a pool is off the program. An overdue row for a pool that is now a
              vegetable garden is how a worklist stops being read. */
           WHEN p.status <> 'active' THEN NULL
           /* AN EXEMPT POOL IS STILL REVIEWED, on the date the council set when
              it granted the exemption, and is not on the ordinary cycle. The
              exemption is a decision about a barrier and not a decision to stop
              looking. */
           WHEN p.exempt_at IS NOT NULL THEN p.exemption_review_on
           WHEN property.pool_effective_months(p.id) IS NULL THEN NULL
           /* A CURRENT CERTIFICATE IS WHAT KEEPS A POOL OFF THE PROGRAM, so the
              next visit is the day it runs out. */
           WHEN (SELECT max(i.certificate_expires_on) FROM property.pool_inspection i
                  WHERE i.pool_id = p.id AND i.certificate_issued_at IS NOT NULL
                    AND i.certificate_superseded_at IS NULL) IS NOT NULL
             THEN (SELECT max(i.certificate_expires_on) FROM property.pool_inspection i
                    WHERE i.pool_id = p.id AND i.certificate_issued_at IS NOT NULL
                      AND i.certificate_superseded_at IS NULL)
           /* Otherwise it is due from the last time anybody looked. */
           WHEN (SELECT max(i.inspected_on) FROM property.pool_inspection i
                  WHERE i.pool_id = p.id) IS NOT NULL
             THEN ((SELECT max(i.inspected_on) FROM property.pool_inspection i
                     WHERE i.pool_id = p.id)
                   + (property.pool_effective_months(p.id) * INTERVAL '1 month'))::date
           /* AND ONLY THEN THE OLD SYSTEM'S WORD FOR IT, which is the fallback
              a council needs on the day it goes live and never again. A real
              inspection, above, outranks a remembered certificate: once an
              officer has actually been, the legacy date stops being consulted
              for ever. */
           WHEN p.legacy_certificate_expires_on IS NOT NULL
             THEN p.legacy_certificate_expires_on
           WHEN p.legacy_last_inspected_on IS NOT NULL
             THEN (p.legacy_last_inspected_on
                   + (property.pool_effective_months(p.id) * INTERVAL '1 month'))::date
           /* A pool nobody has ever looked at, and whose old system said
              nothing, is due now. */
           ELSE current_date
         END
    FROM property.pool p
   WHERE p.id = p_pool
$$;

/* THE FIRE SAFETY DUE DATE, AND THE REASON IT IS COMPUTED THIS WAY.
 *
 * Twelve months from the date on the LAST ACCEPTED annual statement. Not from
 * the one that was returned, because a returned statement is one the council did
 * not accept and treating it as the start of a new year would give a building
 * twelve months for having lodged something wrong. Not from a calendar date,
 * which would make half a register overdue on the day a council switched over.
 * And not from the consent, which would leave a building that lodged late once
 * permanently behind.
 *
 * A building that has NEVER lodged is due from the date of its schedule, and if
 * that is unknown, now. A building whose schedule arrived last week is not
 * overdue; a building whose schedule is dated 2019 and has never lodged is three
 * years overdue, and that is the truth the register exists to tell. */
CREATE OR REPLACE FUNCTION property.fire_safety_next_due(p_building uuid)
RETURNS date LANGUAGE sql STABLE AS $$
  SELECT CASE
           WHEN b.status <> 'active' THEN NULL
           WHEN (SELECT max(s.statement_date) FROM property.fire_safety_statement s
                  WHERE s.building_id = b.id AND s.kind = 'annual'
                    AND s.accepted_at IS NOT NULL) IS NOT NULL
             THEN ((SELECT max(s.statement_date) FROM property.fire_safety_statement s
                     WHERE s.building_id = b.id AND s.kind = 'annual'
                       AND s.accepted_at IS NOT NULL)
                   + ((SELECT st.statement_months FROM property.pool_fire_settings st WHERE st.id = 1)
                      * INTERVAL '1 month'))::date
           ELSE (COALESCE(b.schedule_dated, current_date)
                 + ((SELECT st.statement_months FROM property.pool_fire_settings st WHERE st.id = 1)
                    * INTERVAL '1 month'))::date
         END
    FROM property.fire_safety_building b
   WHERE b.id = p_building
$$;

-- ---------------------------------------------------------------------------
-- 11. THE PERMISSIONS
-- ---------------------------------------------------------------------------
/* THREE BEYOND THE READ, AND TWO OF THEM ARE DECISIONS A COUNCIL DELEGATES BY
 * NAME RATHER THAN TIERS ABOVE THE ONE BEFORE.
 *
 *   poolfire.view    read both registers and their history.
 *   poolfire.edit    add a pool or a building, keep the schedule, record an
 *                    inspection and what did not comply, receive a statement,
 *                    charge a fee. Derived for every write that is not below.
 *   poolfire.certify ISSUE A CERTIFICATE OF COMPLIANCE, and ACCEPT a fire safety
 *                    statement. Separate because s 22F(3) has a council
 *                    inspection carried out only by an AUTHORISED officer, and
 *                    because a certificate saying a child cannot get into a pool
 *                    is the single most consequential record in this module.
 *   poolfire.exempt  GRANT AN EXEMPTION from the barrier requirements under
 *                    s 22. Separate from certify, not a tier above it: it is the
 *                    one decision here that says a pool may lawfully stay as it
 *                    is, it is the decision that is looked at after a drowning,
 *                    and at most councils it is made by a manager or by
 *                    resolution rather than by the officer at the fence.
 *   poolfire.config  the classes, the settings, and CONFIRMING a class against
 *                    the council's own adopted program.
 *
 * THE READ goes to every role that can already see the planning register,
 * because a fire safety schedule is created by a consent and a pool barrier is
 * building compliance, and those are the same team. NEITHER `poolfire.certify`,
 * NOR `poolfire.exempt`, NOR `poolfire.config` IS GRANTED TO ANYTHING: who may
 * certify a pool, who may exempt one and who may say the council's program says
 * what it says are a council's own decisions. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'poolfire.view')
 WHERE 'planning.view' = ANY(permissions)
   AND NOT ('poolfire.view' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'poolfire.edit')
 WHERE 'planning.edit' = ANY(permissions)
   AND NOT ('poolfire.edit' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));
