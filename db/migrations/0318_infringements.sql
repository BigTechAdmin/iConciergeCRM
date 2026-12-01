-- =============================================================================
-- 0318  INFRINGEMENTS AND PENALTY NOTICES
--
-- A council issues penalty notices under the Fines Act 1996 and a dozen other
-- Acts, and until this migration LGERP had nowhere to put one. A ranger could
-- check a plate against a parking permit and could not record what they did
-- about the car that had no permit.
--
-- =============================================================================
-- THE FIVE THINGS THAT MAKE THIS DIFFERENT FROM A FEE
-- =============================================================================
-- A penalty notice looks like a charge and is not one, and every difference
-- below is a rule somewhere in this module:
--
--   1. THE AMOUNT IS SET BY REGULATION, not adopted by the council, and it
--      changes on a date somebody else chooses. So an offence POINTS AT A FEE
--      (property.fee, is_statutory) rather than carrying a number: the fee's
--      per-financial-year amount is already how this product holds "the figure
--      that applies in this year", and the annual penalty uplift becomes the
--      same act as rolling the fee schedule forward.
--
--      And the amount is read for the financial year of THE OFFENCE, not of the
--      day the notice is typed. A notice written in July for an offence in June
--      is a June offence and carries June's penalty. Getting this wrong is a
--      notice that cannot be enforced.
--
--   2. IT IS SERVED, not sent. The Act gives a service date and the clock for
--      payment, review and court election runs from it, so service is its own
--      recorded act with a method and a date rather than an email nobody kept.
--
--   3. IT CAN BE WITHDRAWN, and withdrawal is not deletion. A withdrawn notice
--      stays in the register with its reason and its decision maker, because
--      the council has to be able to say why it withdrew one, and because the
--      pattern of withdrawals is the first thing an auditor asks about.
--
--   4. THERE IS A STATUTORY REVIEW. Section 24 of the Fines Act gives the
--      recipient a right to ask the issuing authority to review, on named
--      grounds, and the review has a decision with reasons. It is not a note on
--      the notice.
--
--   5. NOBODY HERE ENFORCES IT. Enforcement is Revenue NSW's, and this product
--      prepares a referral and records that it was made. It does not transmit,
--      the same honest seam as Single Touch Payroll, and the screens say so.
--
-- =============================================================================
-- WHAT IS DELIBERATELY NOT HERE
-- =============================================================================
-- No demerit points are ever applied by this product: demerits are Transport
-- for NSW's and follow the licence, not the notice. The catalogue records how
-- many a camera-enforced offence carries, because an officer is asked, and that
-- is the end of this product's involvement.
-- =============================================================================

-- Numbering. A penalty notice number is quoted by a resident on the telephone,
-- printed on the notice and used by Revenue NSW, so it is a real number from
-- the shared generator rather than a uuid shown to a person.
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('INFRINGEMENT_NUMBER', 'Penalty Notice Number', 'PN', 1, 7)
ON CONFLICT (code) DO NOTHING;

/* A FEE MODULE OF ITS OWN, so the twenty-four statutory penalties do not land in
   "General" on the Fees & Charges screen. They are not adopted fees — a finance
   team setting them is transcribing a regulation, not resolving a council
   report — and a group of their own is what lets them be reviewed together in
   the week before 1 July, which is when the regulation changes. Placed beside
   Ranger, Parking & Impounding (130) because that is who most of them belong
   to. */
INSERT INTO property.fee_module (code, name, sort_order) VALUES
  ('infringements', 'Penalty Notices (set by regulation)', 135)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1. THE OFFENCE CATALOGUE
-- ---------------------------------------------------------------------------
/* One row per offence a council's officers may issue for, in the council's own
   list. The legislation and the clause are separate columns because a notice
   has to name them and because a council's annual review of its offence list is
   done by legislation.

   `penalty_fee_id` and `company_fee_id` are two fees rather than two amounts:
   many offences carry a higher penalty for a corporation, and both are set by
   the same regulation at the same time. A catalogue row with no fee is a row
   that cannot issue a notice, and the service says so by name rather than
   issuing one for nothing. */
CREATE TABLE IF NOT EXISTS property.offence (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           citext UNIQUE NOT NULL,
  short_title    text NOT NULL,
  legislation    text NOT NULL,
  clause         text,
  /* What kind of officer issues it, which is what decides whose list it is on:
     parking | animals | waste | environment | health | local_law | other. */
  category       text NOT NULL DEFAULT 'other',
  penalty_fee_id uuid REFERENCES property.fee(id) ON DELETE SET NULL,
  company_fee_id uuid REFERENCES property.fee(id) ON DELETE SET NULL,
  /* Recorded because an officer is asked and because it belongs on the notice.
     Nothing in this product applies one. */
  demerit_points integer NOT NULL DEFAULT 0,
  /* Whether this offence is about a VEHICLE, which decides whether the notice
     may be issued against a plate with no person named yet. */
  is_vehicle     boolean NOT NULL DEFAULT false,
  guidance       text,
  is_active      boolean NOT NULL DEFAULT true,
  seq            integer NOT NULL DEFAULT 100,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT offence_category_chk CHECK (category IN ('parking','animals','waste','environment','health','local_law','other')),
  CONSTRAINT offence_demerit_chk CHECK (demerit_points BETWEEN 0 AND 20)
);
CREATE INDEX IF NOT EXISTS idx_offence_category ON property.offence (category) WHERE is_active;
DROP TRIGGER IF EXISTS trg_offence_ts ON property.offence;
CREATE TRIGGER trg_offence_ts BEFORE INSERT OR UPDATE ON property.offence
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON COLUMN property.offence.penalty_fee_id IS
  'The statutory penalty, held as a fee so that the amount is per financial year and the annual uplift is the same act as rolling the fee schedule forward. The amount that applies is the one for the financial year of the OFFENCE, not of the day the notice is written.';

-- ---------------------------------------------------------------------------
-- 2. THE NOTICE
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * THE RECIPIENT IS A SNAPSHOT AS WELL AS A LINK.
 *
 * `customer_id` points at the register where the council's record of a person
 * lives, and the name and address are ALSO copied onto the notice. That is not
 * duplication for its own sake: a penalty notice is served on a person at an
 * address on a day, and what was served is a fact that must not change when
 * somebody later corrects a spelling or the person moves house. Every other
 * register in this product that serves a document does the same.
 *
 * A notice may have no customer at all. A car with no permit and no owner
 * looked up yet is a real notice, issued against a plate, and the person is
 * named afterwards (or nominated by the person who gets it). So the recipient
 * columns are nullable and the service refuses to SERVE a notice with nobody
 * named rather than refusing to write one down.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.infringement (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notice_number   text UNIQUE NOT NULL,
  offence_id      uuid NOT NULL REFERENCES property.offence(id),
  status          text NOT NULL DEFAULT 'draft',
  /* WHEN IT HAPPENED, which is the date every other date in this record is
     measured from, and which decides the penalty amount. */
  offence_at      timestamptz NOT NULL,
  location_text   text,
  property_id     uuid REFERENCES property.property(id) ON DELETE SET NULL,
  street_id       uuid REFERENCES property.street(id) ON DELETE SET NULL,
  parking_area_id uuid REFERENCES property.parking_area(id) ON DELETE SET NULL,
  /* The vehicle, for a vehicle offence. The plate is held normalised beside the
     typed one for the same reason the parking register holds both: "ABC12D" and
     "abc 12 d" are one car. */
  plate           text,
  plate_norm      text,
  plate_state     text,
  vehicle_make    text,
  vehicle_model   text,
  /* Who it is against. */
  customer_id     uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  recipient_name  text,
  recipient_address text,
  is_company      boolean NOT NULL DEFAULT false,
  /* Who issued it, and the plate check it came out of, when it did. */
  officer_id      uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  officer_name    text,
  parking_check_id uuid REFERENCES property.parking_check(id) ON DELETE SET NULL,
  /* The money. `amount` is the penalty AS AT THE OFFENCE DATE, copied here so
     the notice does not change when the regulation does; `fee_charge_id` is the
     charge the money is taken against, which is what gives this module
     receipting, part payment and the resident's own payment screen without a
     second ledger. */
  amount          numeric(12,2) NOT NULL DEFAULT 0,
  fee_charge_id   uuid REFERENCES property.fee_charge(id) ON DELETE SET NULL,
  issued_at       timestamptz,
  served_at       timestamptz,
  service_method  text,
  due_date        date,
  reminder_sent_at timestamptz,
  /* The ends a notice can come to, each with the fact that explains it. */
  paid_at         timestamptz,
  withdrawn_at    timestamptz,
  withdrawn_by    uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  withdrawal_reason text,
  cautioned_at    timestamptz,
  court_elected_at timestamptz,
  referred_at     timestamptz,
  referral_reference text,
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT infringement_status_chk CHECK (status IN
    ('draft','issued','served','under_review','court_elected','referred','paid','withdrawn','cautioned')),
  CONSTRAINT infringement_service_chk CHECK (service_method IS NULL OR service_method IN ('in_person','on_vehicle','post','email')),
  /* A withdrawal says why, always. "Not eligible" on a penalty notice is a door
     slammed on somebody who is entitled to know which of a dozen reasons it
     was, and the council has to be able to answer for the pattern. */
  CONSTRAINT infringement_withdrawn_chk CHECK ((withdrawn_at IS NULL) = (withdrawal_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_infringement_status ON property.infringement (status);
CREATE INDEX IF NOT EXISTS idx_infringement_customer ON property.infringement (customer_id);
CREATE INDEX IF NOT EXISTS idx_infringement_plate ON property.infringement (plate_norm);
CREATE INDEX IF NOT EXISTS idx_infringement_offence_at ON property.infringement (offence_at);
CREATE INDEX IF NOT EXISTS idx_infringement_due ON property.infringement (due_date)
  WHERE status IN ('served','issued');
DROP TRIGGER IF EXISTS trg_infringement_ts ON property.infringement;
CREATE TRIGGER trg_infringement_ts BEFORE INSERT OR UPDATE ON property.infringement
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
/* A penalty notice is the most contested record a council keeps. Everything
   that happens to one is in the audit trail with the officer and the time. */
DROP TRIGGER IF EXISTS trg_audit_infringement ON property.infringement;
CREATE TRIGGER trg_audit_infringement
  AFTER INSERT OR UPDATE OR DELETE ON property.infringement
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

COMMENT ON TABLE property.infringement IS
  'Penalty notices issued by this council. Withdrawn notices stay here with their reason: withdrawal is a decision the council has to be able to answer for, and the pattern of withdrawals is what an auditor asks about first.';

-- ---------------------------------------------------------------------------
-- 3. WHAT HAPPENED TO IT, IN ORDER
-- ---------------------------------------------------------------------------
/* The audit trail answers "who changed what". This answers the different
   question an officer is asked on the telephone: what has happened to my
   notice, in the order it happened, in words. Both are kept because neither
   does the other's job. */
CREATE TABLE IF NOT EXISTS property.infringement_event (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  infringement_id uuid NOT NULL REFERENCES property.infringement(id) ON DELETE CASCADE,
  happened_at     timestamptz NOT NULL DEFAULT now(),
  kind            text NOT NULL,
  detail          text,
  officer_id      uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  officer_name    text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT infringement_event_kind_chk CHECK (kind IN
    ('created','issued','served','reminded','payment','paid','review_requested','review_decided',
     'withdrawn','cautioned','court_elected','referred','nominated','note','amended'))
);
CREATE INDEX IF NOT EXISTS idx_infringement_event ON property.infringement_event (infringement_id, happened_at);
DROP TRIGGER IF EXISTS trg_infringement_event_ts ON property.infringement_event;
CREATE TRIGGER trg_infringement_event_ts BEFORE INSERT OR UPDATE ON property.infringement_event
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- ---------------------------------------------------------------------------
-- 4. THE STATUTORY REVIEW (Fines Act 1996, s 24)
-- ---------------------------------------------------------------------------
/* The grounds are a CODED LIST and not free text, because they are the grounds
   the Act names and because a council reporting on its own review decisions has
   to be able to count them. The reasons for the decision are free text and are
   sent to the applicant, so they are written for a person to read. */
CREATE TABLE IF NOT EXISTS property.infringement_review (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  infringement_id uuid NOT NULL REFERENCES property.infringement(id) ON DELETE CASCADE,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  requested_by    text,
  ground          text NOT NULL,
  submission      text,
  decided_at      timestamptz,
  decided_by      uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  decision        text,
  reasons         text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT infringement_review_ground_chk CHECK (ground IN
    ('mistake_of_identity','offence_not_committed','exceptional_circumstances',
     'special_circumstances','notice_defective','caution_sought','other')),
  CONSTRAINT infringement_review_decision_chk CHECK (decision IS NULL OR decision IN
    ('confirmed','withdrawn','caution','extended'))
);
CREATE INDEX IF NOT EXISTS idx_infringement_review ON property.infringement_review (infringement_id);
/* One review at a time. A second request while the first is undecided is the
   same request arriving twice, and two open reviews on one notice is how a
   notice gets decided twice in opposite directions. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_infringement_review_open
  ON property.infringement_review (infringement_id) WHERE decided_at IS NULL;
DROP TRIGGER IF EXISTS trg_infringement_review_ts ON property.infringement_review;
CREATE TRIGGER trg_infringement_review_ts BEFORE INSERT OR UPDATE ON property.infringement_review
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_infringement_review ON property.infringement_review;
CREATE TRIGGER trg_audit_infringement_review
  AFTER INSERT OR UPDATE OR DELETE ON property.infringement_review
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 5. NOMINATING SOMEBODY ELSE
-- ---------------------------------------------------------------------------
/* A notice issued against a vehicle is served on the registered operator, who
   may not have been driving. The Act lets them nominate the driver, by
   statutory declaration, and the council then issues a fresh notice to the
   person named and withdraws the first.

   The declaration itself is an attachment. What is here is the fact of the
   nomination, the person named, and whether it was accepted, because "we
   nominated in time and heard nothing" is the commonest complaint about this
   part of the process and the only answer to it is a dated record. */
CREATE TABLE IF NOT EXISTS property.infringement_nomination (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  infringement_id uuid NOT NULL REFERENCES property.infringement(id) ON DELETE CASCADE,
  received_at     timestamptz NOT NULL DEFAULT now(),
  nominated_name  text NOT NULL,
  nominated_address text,
  licence_number  text,
  declaration_sighted boolean NOT NULL DEFAULT false,
  outcome         text,
  outcome_reason  text,
  decided_at      timestamptz,
  decided_by      uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  /* The notice issued to the person named, when one was. */
  replacement_id  uuid REFERENCES property.infringement(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT infringement_nomination_outcome_chk CHECK (outcome IS NULL OR outcome IN ('accepted','rejected'))
);
CREATE INDEX IF NOT EXISTS idx_infringement_nomination ON property.infringement_nomination (infringement_id);
DROP TRIGGER IF EXISTS trg_infringement_nomination_ts ON property.infringement_nomination;
CREATE TRIGGER trg_infringement_nomination_ts BEFORE INSERT OR UPDATE ON property.infringement_nomination
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- ---------------------------------------------------------------------------
-- 6. THE COUNCIL'S OWN SETTINGS
-- ---------------------------------------------------------------------------
/* Four numbers and two sentences, and every one of them is a decision a council
   makes rather than a thing this product may assume. The payment period and the
   review period are statutory defaults a council may extend but not shorten,
   which is why the service checks them rather than the screen. */
CREATE TABLE IF NOT EXISTS property.infringement_settings (
  id                int PRIMARY KEY DEFAULT 1,
  /* Days from SERVICE to the due date. The Fines Act gives 28. */
  payment_days      integer NOT NULL DEFAULT 28,
  /* How many days before the due date a reminder goes. Null means none. */
  reminder_days     integer DEFAULT 7,
  /* How long after the due date a notice may sit before it is referred. */
  referral_days     integer NOT NULL DEFAULT 14,
  /* Who the council refers to. Named, not assumed: this product does not
     transmit and the screens say so. */
  enforcement_agency text NOT NULL DEFAULT 'Revenue NSW',
  /* What the council prints at the foot of a notice about asking for a review. */
  review_wording    text,
  /* Whether an officer may issue a caution instead of a notice. */
  allow_caution     boolean NOT NULL DEFAULT true,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT infringement_settings_singleton CHECK (id = 1),
  CONSTRAINT infringement_settings_days_chk CHECK (payment_days BETWEEN 7 AND 180 AND referral_days BETWEEN 0 AND 365)
);
INSERT INTO property.infringement_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
DROP TRIGGER IF EXISTS trg_infringement_settings_ts ON property.infringement_settings;
CREATE TRIGGER trg_infringement_settings_ts BEFORE INSERT OR UPDATE ON property.infringement_settings
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_infringement_settings ON property.infringement_settings;
CREATE TRIGGER trg_audit_infringement_settings
  AFTER INSERT OR UPDATE OR DELETE ON property.infringement_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id');

-- ---------------------------------------------------------------------------
-- 7. THE PERMISSIONS
-- ---------------------------------------------------------------------------
/* THREE, AND THE SPLIT IS THE POINT.
 *
 *   infringements.view     read the register. Derived for every GET.
 *   infringements.edit     write a notice, correct a draft, issue it, record
 *                          its service, take a review request over the counter,
 *                          record a nomination, send a reminder. Derived for
 *                          every write that is not one of the decisions below.
 *   infringements.decide   withdraw one, give a caution instead, record a court
 *                          election, decide a review, decide a nomination, and
 *                          refer one for enforcement. Named explicitly on each
 *                          of those routes.
 *
 * An officer at the kerb issues; they do not withdraw their own notice and they
 * do not decide the review of it. That separation is every council's own policy
 * and the first thing an auditor tests, and a product that offers one permission
 * for both has made it impossible to comply.
 *
 * ---- WHO IS GIVEN WHAT HERE, AND WHO IS NOT -------------------------------
 * The READ goes to every role that can already see the parking scheme or the
 * permit register, which is how `read_only` and a council's own officer roles
 * come to hold every other `.view` in the product.
 *
 * NEITHER OF THE OTHER TWO IS GRANTED TO ANYTHING. Authority to issue a penalty
 * notice is delegated by name under the council's instrument of delegation, and
 * authority to withdraw one is delegated to somebody else again. A migration
 * that handed either of them to a role because the role sounded about right
 * would be a product deciding a council's delegations for it. An administrator
 * gives them out in Administration -> Users & Roles, deliberately, to the people
 * the instrument names.
 *
 * `parking_officer` is deliberately NOT in the list below. That role exists in
 * order to hold ONE permission — the kerbside plate check — so that giving an
 * enforcement contractor a lookup does not hand them the permit register and
 * the health provider's letters in it. Appending anything to it would quietly
 * undo that. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'infringements.view')
 WHERE ('parking.view' = ANY(permissions) OR 'permits.view' = ANY(permissions))
   AND NOT ('infringements.view' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));

-- ---------------------------------------------------------------------------
-- 8. THE NOTICE FOLLOWS ITS MONEY, AND IT HAS TO BE THE DATABASE THAT SAYS SO
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * WHY A TRIGGER AND NOT A LINE OF SERVICE CODE.
 *
 * A penalty is paid as a `property.fee_charge`, through the one payments path
 * every other charge in this council goes through: the counter, the resident's
 * card in the app, a direct debit, a BPAY file. NONE of those knows what an
 * infringement is, and none of them should — PaymentsService taking money for a
 * penalty notice is the same act as taking it for a dog registration.
 *
 * So if "the notice is paid" were set by the module, it would be set only on the
 * paths the module happens to go through. It was: a payment taken at the counter
 * left the charge settled and the notice reading `served` for ever, which is the
 * state the enforcement worklist and the overdue reminder are both computed
 * from. A council would have chased, reminded and referred a notice it had
 * already banked.
 *
 * `paid_at` is also the date the RETENTION runs from. FA450-17.02, which names
 * infringements and penalty notices in terms, keeps them for a minimum of
 * 7 years after ACTION COMPLETED on a user-defined Completed Date, and the
 * resident erasure plan de-identifies one on the same date. Neither can be
 * computed from a column nothing sets.
 *
 * THE REVERSE IS HERE FOR THE SAME REASON. A refund reopens the charge, and a
 * notice left reading `paid` after the money went back is a notice nobody will
 * ever chase. It returns to `served` when it had been served and to `issued`
 * when it had not.
 *
 * WHAT IT WILL NOT TOUCH: a withdrawn notice, a caution, or a draft. Those are
 * decisions, and a charge movement is not allowed to overrule one.
 * ========================================================================= */
CREATE OR REPLACE FUNCTION property.infringement_follows_charge() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'paid' AND COALESCE(OLD.status, '') <> 'paid' THEN
    WITH touched AS (
      UPDATE property.infringement
         SET status = 'paid', paid_at = now(), updated_at = now()
       WHERE fee_charge_id = NEW.id
         AND status IN ('issued', 'served', 'under_review', 'court_elected', 'referred')
      RETURNING id, notice_number
    )
    INSERT INTO property.infringement_event (infringement_id, kind, detail)
    SELECT id, 'paid', 'Paid in full. Nothing further is owed on this notice.' FROM touched;
  ELSIF COALESCE(OLD.status, '') = 'paid' AND NEW.status <> 'paid' AND NEW.balance > 0 THEN
    WITH touched AS (
      UPDATE property.infringement
         SET status = CASE WHEN served_at IS NULL THEN 'issued' ELSE 'served' END,
             paid_at = NULL, updated_at = now()
       WHERE fee_charge_id = NEW.id AND status = 'paid'
      RETURNING id
    )
    INSERT INTO property.infringement_event (infringement_id, kind, detail)
    SELECT id, 'note', 'A payment on this notice was reversed, so it is payable again.' FROM touched;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_infringement_follows_charge ON property.fee_charge;
CREATE TRIGGER trg_infringement_follows_charge
  AFTER UPDATE OF status ON property.fee_charge
  FOR EACH ROW EXECUTE FUNCTION property.infringement_follows_charge();
