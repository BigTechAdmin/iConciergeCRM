-- =============================================================================
-- 0321  FOOD AND HEALTH INSPECTIONS, AND SCORES ON DOORS
--
-- A council inspects the premises in its area whether or not it has a system:
-- every cafe, every takeaway, every skin penetration studio, every public pool,
-- every cooling tower. Until this migration LGERP could record an inspection
-- only against a PERMIT (property.permit_inspection, one row with an outcome
-- and a note), which is the wrong shape for the work in a way worth setting out
-- before any of the tables below.
--
-- =============================================================================
-- THE PREMISES IS NOT THE PERMIT, AND THAT IS THE WHOLE STRUCTURE
-- =============================================================================
-- A food business registration is an annual act. The PREMISES is the thing a
-- council inspects for twenty years, through four proprietors, three trading
-- names and a change of use. Its inspection history, its rating and its
-- complaint record belong to the place, not to whichever registration happened
-- to be current when an officer walked in.
--
-- A product that hangs inspections off the permit loses the lot every time the
-- permit is renewed or the business is sold, and the question an environmental
-- health officer actually asks -- "what have we found at this address before?"
-- -- becomes unanswerable. So property.premises is its own register, it carries
-- the CURRENT registration as a link, and the inspections hang off the
-- premises.
--
-- =============================================================================
-- THE SIX THINGS THAT MAKE THIS DIFFERENT FROM A CHECKLIST
-- =============================================================================
--   1. THE SCORE IS CALCULATED, NEVER TYPED. An inspection is assessed against
--      the standardised Food Premises Assessment Report: points accumulate for
--      each non-compliance, and the band follows from the total. An officer who
--      could type a star rating is an officer who types the one the proprietor
--      asked for.
--
--   2. A CRITICAL FAILURE OVERRIDES THE TOTAL. The published bands are 0 to 3
--      points for five stars, 4 to 8 for four, 9 to 15 for three, and no grade
--      above 15 OR on any critical failure. So a premises with two points and
--      one critical failure gets NO GRADE, and a product that only summed
--      points would have given it five stars. That is the defect this module is
--      built around and the one the suite asserts first.
--
--   3. A RATING LASTS UNTIL THE NEXT ROUTINE INSPECTION, not for a term. There
--      is no expiry date to compute: the certificate is displayed until the
--      next inspection, and an unannounced inspection replaces the rating even
--      if the certificate has not "expired". So a rating is SUPERSEDED by the
--      inspection that follows it, the way an annual permit is, and the premises
--      has exactly one live rating at a time.
--
--   4. THE REVIEW IS OF THE SCORE, NOT OF THE INSPECTION, it has a short window
--      and four grounds, and it may go DOWN as well as up. A business asks
--      within the council's own window, on one of the four grounds, and the
--      council answers within its own target. Nobody else may ask: there is no
--      third-party right of appeal against somebody else's rating.
--
--   5. THE IMPROVEMENT NOTICE AND THE PROHIBITION ORDER ARE ORDERS, and they go
--      through the module built for them in migration 0320. An improvement
--      notice compels a person to do something by a date and is appealable, and
--      a prohibition order closes a business. Neither is a note on an
--      inspection, and building a second path to them here is how two modules
--      come to disagree about what was served. So an inspection RECORDS which
--      order followed.
--
--   6. NOTHING HERE IS PUBLISHED BY THIS PRODUCT. A council that runs Scores on
--      Doors publishes its ratings on its own website, and the NSW Food
--      Authority keeps its own register of businesses that have been penalised.
--      LGERP publishes nothing and transmits nothing: it prepares the list for a
--      council to publish and it says so where somebody would otherwise assume
--      otherwise.
--
-- =============================================================================
-- WHAT IS DELIBERATELY NOT HERE
-- =============================================================================
-- NO RISK FREQUENCY SHIPS AS LAW. How often a premises is inspected follows its
-- risk, and the classification is the council's own program decision made
-- inside whatever framework the Food Authority has it working to. The
-- classification table ships with a starting set and the months are the
-- council's to set, because a frequency built into a product is a frequency
-- nobody at the council chose.
--
-- NO ACT OR SECTION NUMBER IS ASSERTED for the improvement notice or the
-- prohibition order. They are given through the orders module, where the
-- provision is a catalogue row the council confirms against the Act. Same
-- decision as migration 0320 and for the same reason.
--
-- Additive and idempotent.
-- =============================================================================

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('PREMISES_NUMBER', 'Premises Number', 'PR', 1, 6),
  ('INSPECTION_NUMBER', 'Inspection Number', 'INSP', 1, 6)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1. THE RISK CLASSIFICATION, WHICH DECIDES HOW OFTEN
-- ---------------------------------------------------------------------------
/* One row per class of risk this council works to, with the number of months
   between routine inspections. The months are the COUNCIL'S, for the reason in
   the header: a frequency built into a product is one nobody chose.

   `priority_code` is free text because the shape of it differs: a council
   working to a priority classification writes P1, P2, P3; one working to a risk
   rating writes high, medium, low. This product does not tell a council which
   framework it is in. */
CREATE TABLE IF NOT EXISTS property.premises_risk_class (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE,
  name             text NOT NULL,
  /** The council's own label for it within whatever framework it works to. */
  priority_code    text,
  /** Months between routine inspections. NULL means the council has not decided
   *  yet, and a premises in such a class never becomes due, which the worklist
   *  reports rather than hiding. */
  inspection_months integer,
  /** What kind of premises falls in here, in the council's words. */
  guidance         text,
  is_active        boolean NOT NULL DEFAULT true,
  seq              integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT premises_risk_name_chk CHECK (btrim(name) <> ''),
  CONSTRAINT premises_risk_months_chk
    CHECK (inspection_months IS NULL OR inspection_months BETWEEN 1 AND 120)
);
DROP TRIGGER IF EXISTS trg_premises_risk_ts ON property.premises_risk_class;
CREATE TRIGGER trg_premises_risk_ts BEFORE INSERT OR UPDATE ON property.premises_risk_class
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_premises_risk ON property.premises_risk_class;
CREATE TRIGGER trg_audit_premises_risk
  AFTER INSERT OR UPDATE OR DELETE ON property.premises_risk_class
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 2. THE PREMISES REGISTER
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * The place, not the paperwork. See the header.
 *
 * `trading_name` and `proprietor_name` are on the PREMISES and are the current
 * ones. They change, and when they change the history of what was found at the
 * address does not. An inspection keeps its own snapshot of both, so a report
 * about an inspection in 2019 names the business that was there in 2019.
 *
 * `permit_id` is the CURRENT registration and is nullable in both directions of
 * meaning: a premises trading without a registration is exactly the premises an
 * officer most wants on the list, and a registration that has lapsed leaves the
 * premises on the register rather than removing it from view.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.premises (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  premises_number  text NOT NULL UNIQUE,
  /** The name on the door. */
  trading_name     text NOT NULL,
  /** food_retail | food_temporary | mobile_food | skin_penetration |
   *  hairdresser_beauty | public_pool | cooling_tower | mortuary |
   *  caravan_park | boarding_house | other. Checked, because the kind decides
   *  which program a premises belongs to and an unrecognised one is a premises
   *  that appears on no list. */
  premises_kind    text NOT NULL DEFAULT 'food_retail',
  property_id      uuid REFERENCES property.property(id) ON DELETE SET NULL,
  /** Where it is, as it is written. A mobile food vehicle has no property. */
  address_text     text,
  /** The proprietor. `customer_id` where they are on the register, which is what
   *  lets them see their own premises in the app and be charged a re-inspection
   *  fee through the one ledger. */
  customer_id      uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  proprietor_name  text,
  abn              text,
  /** The current registration, where there is one. */
  permit_id        uuid REFERENCES property.permit(id) ON DELETE SET NULL,
  risk_class_id    uuid REFERENCES property.premises_risk_class(id) ON DELETE SET NULL,
  /** active | not_trading | closed | seasonal. `not_trading` is distinct from
   *  `closed`: a cafe shut for six weeks is not a cafe that has gone, and
   *  treating the two the same is how a council stops inspecting a premises
   *  that reopened. */
  status           text NOT NULL DEFAULT 'active',
  opened_on        date,
  closed_on        date,
  /** WHETHER THIS PREMISES IS IN THE RATING SCHEME. Not every premises is: a
   *  temporary stall, a mobile vehicle and a premises licensed and audited by
   *  the Food Authority are outside it, and a premises outside the scheme is
   *  inspected and scored and simply gets no certificate. */
  in_rating_scheme boolean NOT NULL DEFAULT false,
  /** Whether the proprietor has agreed the council may publish this premises'
   *  rating on the council's own website. The council publishes; this product
   *  does not. See the header. */
  publish_consent  boolean NOT NULL DEFAULT false,
  /** The council's own override of the risk frequency for this one premises,
   *  in months. A new business gets looked at sooner than its class says, and a
   *  premises with a history gets looked at more often than one without. */
  inspection_months_override integer,
  /** When the next routine inspection is due. MAINTAINED BY THE MODULE from the
   *  last routine inspection and the frequency, and kept on the row rather than
   *  computed on every read because the worklist and the dashboard both sort on
   *  it over thousands of premises. */
  next_due_on      date,
  notes            text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT premises_trading_name_chk CHECK (btrim(trading_name) <> ''),
  CONSTRAINT premises_kind_chk CHECK (premises_kind IN
    ('food_retail', 'food_temporary', 'mobile_food', 'skin_penetration',
     'hairdresser_beauty', 'public_pool', 'cooling_tower', 'mortuary',
     'caravan_park', 'boarding_house', 'other')),
  CONSTRAINT premises_status_chk CHECK (status IN ('active', 'not_trading', 'closed', 'seasonal')),
  CONSTRAINT premises_closed_chk CHECK ((status = 'closed') = (closed_on IS NOT NULL)),
  CONSTRAINT premises_months_override_chk
    CHECK (inspection_months_override IS NULL OR inspection_months_override BETWEEN 1 AND 120),
  /* A premises that has gone is not published and is not in the scheme. */
  CONSTRAINT premises_closed_not_published_chk
    CHECK (status <> 'closed' OR publish_consent = false)
);
CREATE INDEX IF NOT EXISTS idx_premises_kind ON property.premises (premises_kind, status);
CREATE INDEX IF NOT EXISTS idx_premises_property ON property.premises (property_id)
  WHERE property_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_premises_customer ON property.premises (customer_id)
  WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_premises_due ON property.premises (next_due_on)
  WHERE status IN ('active', 'seasonal');
CREATE INDEX IF NOT EXISTS idx_premises_name_trgm ON property.premises USING gin (trading_name gin_trgm_ops);
DROP TRIGGER IF EXISTS trg_premises_ts ON property.premises;
CREATE TRIGGER trg_premises_ts BEFORE INSERT OR UPDATE ON property.premises
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_premises ON property.premises;
CREATE TRIGGER trg_audit_premises
  AFTER INSERT OR UPDATE OR DELETE ON property.premises
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 3. THE INSPECTION
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * One visit, with its score and what came of it.
 *
 * THE SNAPSHOT COLUMNS. `trading_name` and `proprietor_name` are copied here at
 * the time of the inspection and never refreshed. A premises changes hands, and
 * a report about what was found in 2019 has to name the business that was there
 * in 2019 rather than the one there now. Same reasoning as the provision
 * snapshot on a regulatory order.
 *
 * THE SCORE COLUMNS ARE WRITTEN BY THE MODULE, NEVER BY A SCREEN. `points` is
 * the sum of the items below, `critical_failure` is whether any of them was
 * critical, and `stars` follows from the two of them through the council's own
 * bands. The service recomputes all three whenever an item changes, which is
 * why there is no trigger here: the recomputation has to read the council's
 * settings, and a trigger that read settings would be a trigger nobody could
 * reason about.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.premises_inspection (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_number text NOT NULL UNIQUE,
  premises_id      uuid NOT NULL REFERENCES property.premises(id) ON DELETE CASCADE,
  /** routine | initial | re_inspection | rating_review | complaint | follow_up.
   *  WHICH KIND MATTERS TO THE RATING: a routine, an initial and a rating review
   *  produce a rating; a complaint visit and a follow-up do not, because a
   *  council that re-rated a premises every time somebody rang up about it
   *  would be rating the complaint rather than the premises. */
  kind             text NOT NULL DEFAULT 'routine',
  /** Whether the premises knew the officer was coming. An unannounced
   *  inspection is the one the scheme is built on. */
  announced        boolean NOT NULL DEFAULT false,
  inspected_on     date NOT NULL DEFAULT current_date,
  officer_id       uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  officer_name     text,
  /** The snapshot. See the header. */
  trading_name     text,
  proprietor_name  text,
  /** Who was there, and what they were told. A person present at the premises
   *  who is given the report is the whole of the proof that the business knew. */
  present_name     text,
  present_role     text,

  -- ---- the score, written by the module ----
  /** Total points accumulated against the assessment. */
  points           integer NOT NULL DEFAULT 0,
  critical_failure boolean NOT NULL DEFAULT false,
  /** 5 | 4 | 3 | 0. Zero is NO GRADE, which is a real outcome and not a missing
   *  one. NULL means this kind of inspection does not produce a rating. */
  stars            integer,
  /** The council's own word for the band: Excellent, Very Good, Good, No grade. */
  rating_band      text,
  /** Issued, and when the rating stopped being the live one. A rating lasts
   *  until the next inspection that produces one, which is why this is a
   *  supersession and not an expiry date. */
  certificate_issued_at timestamptz,
  certificate_returned_at timestamptz,
  rating_superseded_at timestamptz,
  rating_superseded_by uuid REFERENCES property.premises_inspection(id) ON DELETE SET NULL,

  -- ---- what came of it ----
  /** The improvement notice or prohibition order that followed, which is a
   *  regulatory order given through the orders module. NOT reimplemented here:
   *  see point 5 in the header. */
  order_id         uuid REFERENCES property.regulatory_order(id) ON DELETE SET NULL,
  /** The penalty notice that followed, issued in Penalty Notices. */
  infringement_id  uuid REFERENCES property.infringement(id) ON DELETE SET NULL,
  /** The charge raised for this visit, where the council charges for one. A
   *  re-inspection and a rating review inspection are both chargeable; a
   *  routine inspection in most councils is not. */
  fee_charge_id    uuid REFERENCES property.fee_charge(id) ON DELETE SET NULL,
  /** When the next routine inspection fell due as a result of this one. Kept so
   *  the council can show what the program said at the time. */
  next_due_on      date,
  /** The officer's own summary, which is what the proprietor is given. */
  detail           text,
  notes            text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT premises_insp_kind_chk CHECK (kind IN
    ('routine', 'initial', 're_inspection', 'rating_review', 'complaint', 'follow_up')),
  CONSTRAINT premises_insp_points_chk CHECK (points >= 0),
  CONSTRAINT premises_insp_stars_chk CHECK (stars IS NULL OR stars IN (0, 3, 4, 5)),
  /* A band without a rating, or a rating without a band, is half an answer. */
  CONSTRAINT premises_insp_band_chk CHECK ((stars IS NULL) = (rating_band IS NULL)),
  /* A certificate for no grade is the thing the scheme is careful about: a
     premises that did not reach the pass mark gets NO certificate. */
  CONSTRAINT premises_insp_cert_chk
    CHECK (certificate_issued_at IS NULL OR (stars IS NOT NULL AND stars > 0)),
  /* A supersession names what superseded it. */
  CONSTRAINT premises_insp_superseded_chk
    CHECK ((rating_superseded_at IS NULL) OR (stars IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_premises_insp_premises
  ON property.premises_inspection (premises_id, inspected_on DESC);
/* THE LIVE RATING, which is the one query this module runs most: at most one
   rating-bearing inspection per premises has not been superseded. Partial and
   unique, so the database refuses two live ratings rather than the service
   having to remember. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_premises_live_rating
  ON property.premises_inspection (premises_id)
  WHERE stars IS NOT NULL AND rating_superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_premises_insp_order ON property.premises_inspection (order_id)
  WHERE order_id IS NOT NULL;
DROP TRIGGER IF EXISTS trg_premises_insp_ts ON property.premises_inspection;
CREATE TRIGGER trg_premises_insp_ts BEFORE INSERT OR UPDATE ON property.premises_inspection
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_premises_insp ON property.premises_inspection;
CREATE TRIGGER trg_audit_premises_insp
  AFTER INSERT OR UPDATE OR DELETE ON property.premises_inspection
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 4. WHAT WAS FOUND, ITEM BY ITEM
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * One row per non-compliance. The rows ARE the score: the inspection's points
 * are their sum and its critical failure is whether any of them was critical,
 * recomputed by the service whenever one is added, changed or removed.
 *
 * A COMPLIANT INSPECTION HAS NO ROWS HERE, which is the right shape: a product
 * that wrote a row for every item on the form, compliant or not, would store
 * forty rows per visit to say nothing, and the report a proprietor is handed
 * would be forty lines of "satisfactory" with the two that matter buried in it.
 *
 * `area_code` is the heading on the assessment form, so the report comes out
 * grouped the way the form is and a council can see which heading it is finding
 * things under across the whole area.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.premises_inspection_item (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_id    uuid NOT NULL REFERENCES property.premises_inspection(id) ON DELETE CASCADE,
  /** The heading on the assessment form. */
  area_code        text NOT NULL,
  /** WHAT WAS FOUND, in the officer's words. NOT NULL: a point scored against a
   *  business with nothing written about it is a point nobody can defend on a
   *  review, and the review is of the score. */
  detail           text NOT NULL,
  points           integer NOT NULL DEFAULT 0,
  /** A critical food safety failure, which takes the rating to no grade whatever
   *  the total is. See point 2 in the header. */
  is_critical      boolean NOT NULL DEFAULT false,
  /** What the business has to do, and by when, where the officer set a date on
   *  the day rather than giving a notice. */
  rectify_by       date,
  rectified_on     date,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT premises_item_detail_chk CHECK (btrim(detail) <> ''),
  CONSTRAINT premises_item_points_chk CHECK (points >= 0 AND points <= 100),
  CONSTRAINT premises_item_area_chk CHECK (btrim(area_code) <> '')
);
CREATE INDEX IF NOT EXISTS idx_premises_item_insp ON property.premises_inspection_item (inspection_id);
CREATE INDEX IF NOT EXISTS idx_premises_item_area ON property.premises_inspection_item (area_code);
DROP TRIGGER IF EXISTS trg_premises_item_ts ON property.premises_inspection_item;
CREATE TRIGGER trg_premises_item_ts BEFORE INSERT OR UPDATE ON property.premises_inspection_item
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_premises_item ON property.premises_inspection_item;
CREATE TRIGGER trg_audit_premises_item
  AFTER INSERT OR UPDATE OR DELETE ON property.premises_inspection_item
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 5. THE REVIEW OF A SCORE
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * A business that disagrees with its rating asks the council to look at the
 * SCORE again. Four things about it are rules rather than preferences:
 *
 *   THE WINDOW IS SHORT and runs from the inspection, not from the certificate
 *   arriving. The council's own figure, in the settings.
 *
 *   THE GROUNDS ARE A CLOSED LIST: how the Code or the Act was interpreted, the
 *   score given to one breach, the total, or the category a breach was put in.
 *   "I do not like it" is not a ground, and a product that took free text would
 *   be inviting a review it then had to refuse.
 *
 *   IT MAY GO DOWN. A review that can only help is not a review, and the
 *   business is told so before it asks.
 *
 *   NOBODY ELSE MAY ASK. There is no third-party right of review against
 *   somebody else's rating, which is why this table has no column for one.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.premises_rating_review (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_id    uuid NOT NULL REFERENCES property.premises_inspection(id) ON DELETE CASCADE,
  requested_at     timestamptz NOT NULL DEFAULT now(),
  requested_by_name text NOT NULL,
  /** code_interpretation | breach_score | total_score | breach_category */
  ground           text NOT NULL,
  /** What the business says, which is what the council's reasons answer. */
  submission       text NOT NULL,
  /** Where it came in through the business's own app. */
  customer_id      uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  decided_at       timestamptz,
  decided_by       uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  decided_by_name  text,
  /** no_change | increased | decreased */
  outcome          text,
  /** The rating after the review, where it changed. */
  new_stars        integer,
  new_points       integer,
  /** The council's reasons, which are sent to the business. */
  reasons          text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT premises_review_name_chk CHECK (btrim(requested_by_name) <> ''),
  CONSTRAINT premises_review_submission_chk CHECK (btrim(submission) <> ''),
  CONSTRAINT premises_review_ground_chk CHECK (ground IN
    ('code_interpretation', 'breach_score', 'total_score', 'breach_category')),
  CONSTRAINT premises_review_outcome_chk
    CHECK (outcome IS NULL OR outcome IN ('no_change', 'increased', 'decreased')),
  /* A decision with nobody's name on it did not happen, and a decision with no
     reasons is one the business cannot answer. */
  CONSTRAINT premises_review_decided_chk
    CHECK (decided_at IS NULL OR (btrim(COALESCE(decided_by_name, '')) <> ''
                                  AND btrim(COALESCE(reasons, '')) <> ''
                                  AND outcome IS NOT NULL)),
  CONSTRAINT premises_review_stars_chk CHECK (new_stars IS NULL OR new_stars IN (0, 3, 4, 5)),
  /* An outcome that changed the rating has to say what to. */
  CONSTRAINT premises_review_changed_chk
    CHECK (outcome IS NULL OR outcome = 'no_change' OR new_stars IS NOT NULL)
);
/* ONE OPEN REVIEW PER INSPECTION. A business that asks twice is asking about the
   same score, and two open reviews are two answers to one question. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_premises_review_open
  ON property.premises_rating_review (inspection_id) WHERE decided_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_premises_review_insp ON property.premises_rating_review (inspection_id);
DROP TRIGGER IF EXISTS trg_premises_review_ts ON property.premises_rating_review;
CREATE TRIGGER trg_premises_review_ts BEFORE INSERT OR UPDATE ON property.premises_rating_review
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_premises_review ON property.premises_rating_review;
CREATE TRIGGER trg_audit_premises_review
  AFTER INSERT OR UPDATE OR DELETE ON property.premises_rating_review
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 6. THE HISTORY
-- ---------------------------------------------------------------------------
/* The dated record of one premises, in the order it happened: registered,
 * inspected, rated, notice given, closed, reopened. It is the answer to "what
 * have we found at this address before", which is the question the premises
 * register exists for. */
CREATE TABLE IF NOT EXISTS property.premises_event (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  premises_id      uuid NOT NULL REFERENCES property.premises(id) ON DELETE CASCADE,
  kind             text NOT NULL,
  detail           text,
  officer_id       uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  officer_name     text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT premises_event_kind_chk CHECK (btrim(kind) <> '')
);
CREATE INDEX IF NOT EXISTS idx_premises_event ON property.premises_event (premises_id, created_at DESC);
DROP TRIGGER IF EXISTS trg_premises_event_ts ON property.premises_event;
CREATE TRIGGER trg_premises_event_ts BEFORE INSERT OR UPDATE ON property.premises_event
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- ---------------------------------------------------------------------------
-- 7. THE SETTINGS, WHICH ARE WHERE THE SCHEME'S FIGURES LIVE
-- ---------------------------------------------------------------------------
/* A singleton, one row with id = 1, enforced by a check constraint.
 *
 * THE BANDS ARE HERE AND NOT IN THE CODE, because they belong to the scheme a
 * council has adopted rather than to this product. They ship at the published
 * figures of the scheme as participating councils run it, and a council that
 * adopts different ones changes them in one place and every rating after that
 * follows. The bands are read every time a score is computed, so a council that
 * changes them does not silently rewrite the ratings it has already issued.
 *
 * THE CRITICAL POINTS FIGURE IS A FLOOR, not a flag: an item worth that many
 * points or more is critical whatever anybody ticked, which is what stops a
 * five-star certificate going to a premises with a serious failure on it. */
CREATE TABLE IF NOT EXISTS property.premises_settings (
  id                      integer PRIMARY KEY DEFAULT 1,
  /** Whether this council runs the rating scheme at all. */
  rating_scheme_on        boolean NOT NULL DEFAULT true,
  /** The council's own name for the scheme, printed on the certificate. */
  scheme_name             text,
  /** The bands, as a maximum number of points for each. */
  five_star_max           integer NOT NULL DEFAULT 3,
  four_star_max           integer NOT NULL DEFAULT 8,
  three_star_max          integer NOT NULL DEFAULT 15,
  /** An item worth this many points or more is a critical failure, which takes
   *  the rating to no grade whatever the total is. */
  critical_points         integer NOT NULL DEFAULT 8,
  /** The band labels, in the council's words. */
  five_star_label         text NOT NULL DEFAULT 'Excellent',
  four_star_label         text NOT NULL DEFAULT 'Very Good',
  three_star_label        text NOT NULL DEFAULT 'Good',
  no_grade_label          text NOT NULL DEFAULT 'No grade',
  /** Days from the inspection in which a business may ask for its score to be
   *  reviewed, and the working days the council aims to answer in. */
  review_window_days      integer NOT NULL DEFAULT 7,
  review_target_days      integer NOT NULL DEFAULT 10,
  /** How many paid rating review inspections a business may have in a financial
   *  year, and how long after approval one must happen within. */
  review_inspections_per_year integer NOT NULL DEFAULT 1,
  review_inspection_months integer NOT NULL DEFAULT 3,
  /** The default months between routine inspections, for a premises whose risk
   *  class has none set. */
  default_inspection_months integer NOT NULL DEFAULT 12,
  /** How many days before a premises is due it appears on the worklist. */
  followup_lead_days      integer NOT NULL DEFAULT 30,
  /** Whether a proprietor may ask for a review in the resident app. */
  portal_reviews          boolean NOT NULL DEFAULT true,
  /** The council's own wording about publishing ratings, and about the return
   *  it prepares. Both ship blank: see the seams in the header. */
  publish_wording         text,
  return_wording          text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT premises_settings_singleton_chk CHECK (id = 1),
  /* THE BANDS HAVE TO ASCEND. Bands that cross over are bands that give two
     answers to one score, and the wrong one of the two is the one that gets
     printed on a certificate. */
  CONSTRAINT premises_settings_bands_chk
    CHECK (five_star_max >= 0 AND four_star_max > five_star_max AND three_star_max > four_star_max),
  CONSTRAINT premises_settings_critical_chk CHECK (critical_points BETWEEN 1 AND 100),
  CONSTRAINT premises_settings_review_chk
    CHECK (review_window_days BETWEEN 1 AND 90 AND review_target_days BETWEEN 1 AND 90),
  CONSTRAINT premises_settings_review_insp_chk
    CHECK (review_inspections_per_year BETWEEN 0 AND 12 AND review_inspection_months BETWEEN 1 AND 24),
  CONSTRAINT premises_settings_months_chk CHECK (default_inspection_months BETWEEN 1 AND 120),
  CONSTRAINT premises_settings_lead_chk CHECK (followup_lead_days BETWEEN 0 AND 365)
);
INSERT INTO property.premises_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
DROP TRIGGER IF EXISTS trg_premises_settings_ts ON property.premises_settings;
CREATE TRIGGER trg_premises_settings_ts BEFORE INSERT OR UPDATE ON property.premises_settings
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_premises_settings ON property.premises_settings;
CREATE TRIGGER trg_audit_premises_settings
  AFTER INSERT OR UPDATE OR DELETE ON property.premises_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id');

-- ---------------------------------------------------------------------------
-- 8. WHEN A PREMISES IS NEXT DUE, DECIDED IN ONE PLACE
-- ---------------------------------------------------------------------------
/* THE FOUR-WAY RULE, AND WHY IT IS A FUNCTION RATHER THAN FOUR COPIES.
 *
 * Four things change when a premises is next due: adding it, inspecting it,
 * changing its class or its own frequency, and changing the MONTHS on a class
 * a few hundred premises are in. Written out at each of those, the rule drifts,
 * and the way it drifts is silent: a premises stops coming up and nobody
 * notices, because a premises that never becomes due never becomes overdue
 * either. So the rule is here, and those four call it.
 *
 * AND THE RULE HAS A DISTINCTION IN IT WORTH STATING OUT LOUD:
 *
 *   an OVERRIDE on the premises wins, always. It is a decision about this one
 *   business and a class change must not quietly undo it.
 *
 *   a class WITH months gives the months.
 *
 *   a class WITHOUT months means NEVER DUE, and that is a decision rather than
 *   a gap: it is what the on-request class is for, and the worklist reports the
 *   premises in it as a group of its own.
 *
 *   NO CLASS AT ALL falls back to the council's default, and this is the half
 *   that is easy to get wrong in the expensive direction. An unclassified
 *   premises is one nobody has got to yet, not one the council decided to leave
 *   alone, and treating it like the on-request class would drop every newly
 *   keyed premises out of the program until somebody happened to classify it.
 *
 * A premises that has never had a routine or initial inspection is due FROM THE
 * DAY IT OPENED rather than a cycle after it, because a new food business is
 * the one a council most wants to see early and a twelve-month cycle would have
 * an officer arrive after a year of trading. */
CREATE OR REPLACE FUNCTION property.premises_effective_months(p_premises uuid)
RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT CASE
           WHEN p.inspection_months_override IS NOT NULL THEN p.inspection_months_override
           WHEN p.risk_class_id IS NULL
             THEN (SELECT s.default_inspection_months FROM property.premises_settings s WHERE s.id = 1)
           ELSE rc.inspection_months
         END
    FROM property.premises p
    LEFT JOIN property.premises_risk_class rc ON rc.id = p.risk_class_id
   WHERE p.id = p_premises
$$;

CREATE OR REPLACE FUNCTION property.premises_next_due(p_premises uuid)
RETURNS date LANGUAGE sql STABLE AS $$
  SELECT CASE
           /* A closed premises is off the program. An overdue row for a shop
              that has gone is how a worklist stops being read. */
           WHEN p.status = 'closed' THEN NULL
           WHEN property.premises_effective_months(p.id) IS NULL THEN NULL
           WHEN (SELECT max(i.inspected_on) FROM property.premises_inspection i
                  WHERE i.premises_id = p.id AND i.kind IN ('routine', 'initial')) IS NULL
             THEN COALESCE(p.opened_on, current_date)
           ELSE ((SELECT max(i.inspected_on) FROM property.premises_inspection i
                   WHERE i.premises_id = p.id AND i.kind IN ('routine', 'initial'))
                 + (property.premises_effective_months(p.id) * INTERVAL '1 month'))::date
         END
    FROM property.premises p
   WHERE p.id = p_premises
$$;

-- ---------------------------------------------------------------------------
-- 9. THE PERMISSIONS
-- ---------------------------------------------------------------------------
/* FOUR, AND THE SPLIT THAT MATTERS IS THE THIRD.
 *
 *   health.view     read the register and the inspection history.
 *   health.edit     add a premises, record an inspection and its findings,
 *                   issue the certificate, take a review request at the
 *                   counter. Derived for every write that is not one below.
 *   health.review   DECIDE a review of a score. Separate because the officer
 *                   who awarded the score must not be the person who decides
 *                   the review of it, and the module refuses that by NAME as
 *                   well as by permission.
 *   health.config   the risk classes, the bands and the settings. Changing a
 *                   band changes what every future rating means.
 *
 * THE READ goes to every role that can already see the permit register, because
 * a food business registration is a permit and the people who issue them are
 * the people who inspect. NEITHER `health.review` NOR `health.config` IS
 * GRANTED TO ANYTHING: who may overturn a score is a council's own decision
 * and a migration that guessed would be making it for them. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'health.view')
 WHERE 'permits.view' = ANY(permissions)
   AND NOT ('health.view' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'health.edit')
 WHERE 'permits.edit' = ANY(permissions)
   AND NOT ('health.edit' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));
