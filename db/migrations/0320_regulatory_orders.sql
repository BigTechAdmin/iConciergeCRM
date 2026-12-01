-- =============================================================================
-- 0320  REGULATORY ORDERS AND NOTICES
--
-- A council's second enforcement instrument, and the one with teeth. A penalty
-- notice punishes something that has already happened; an ORDER compels a
-- person to do something, or to stop doing it, and if they do not the council
-- may do the work itself and send them the bill. Until this migration LGERP
-- could record an order only against a development application
-- (property.da_breach_notice, migration 0231), which covers the planning
-- officer and nobody else: the health inspector who finds a food premises
-- filthy, the ranger standing in front of a swimming pool with no fence, the
-- building surveyor looking at a retaining wall about to come down, and the
-- waste officer at a house with a metre of rubbish in the yard all give orders
-- and none of them had anywhere to put one.
--
-- =============================================================================
-- THE SEVEN THINGS THAT MAKE AN ORDER DIFFERENT FROM A LETTER
-- =============================================================================
-- Every one of them is a refusal somewhere in this module, with the reason in
-- the sentence the officer is shown.
--
--   1. THE RECIPIENT IS TOLD FIRST. Both regimes require a notice of intention
--      to give the order: the proposed terms, the period for compliance, and a
--      statement that the person may make representations. Under the
--      Environmental Planning and Assessment Act 1979 that is Schedule 5
--      clause 8, and the Local Government Act 1993 has its own equivalent. An
--      order given without it is an order set aside, so an order cannot be
--      given here from an order type whose catalogue row says a notice is
--      required unless a notice was served and its period has closed.
--
--   2. SOME ORDERS ARE EXEMPT FROM THAT, AND SO IS AN EMERGENCY. A handful of
--      the s124 orders carry their own exemption, and under the EP&A Act the
--      natural justice requirements do not apply where the order is given in an
--      emergency (Schedule 5 clause 6(2)). Both are real, and both are the
--      commonest way a council gives an order it cannot defend. So the
--      exemption lives on the catalogue row where the council put it, and the
--      emergency path demands the emergency grounds IN WRITING before it will
--      produce an order.
--
--   3. THE REPRESENTATIONS HAVE TO BE CONSIDERED, and considered BEFORE the
--      order is given. The EP&A Act says the authority must hear and consider
--      them (Schedule 5 clause 14) and may then give the order as proposed,
--      give it modified, or not give it at all (clause 15). All three are
--      recorded outcomes here, including the third, because "we decided not to"
--      is the outcome a council is asked about and the one a product usually
--      has nowhere to put.
--
--   4. THE REASONS ARE GIVEN WITH THE ORDER, not afterwards. Schedule 5 clause
--      5 requires the reasons at the time the order is given, and the Land and
--      Environment Court has held that an order lacking sufficient reasons is
--      unlawful (McCudden v Cowra Shire Council [2016] NSWLEC 14). So `reasons`
--      is NOT NULL from the moment the stage becomes `given`, enforced by a
--      constraint rather than by a screen remembering to ask.
--
--   5. IT IS SERVED, and the intention and the order are TWO DOCUMENTS served
--      separately, on everybody who has to get them. The owner and the occupier
--      of one lot are two parties, and that is the reason the service table has
--      more than one row per order.
--
--   6. THE COMPLIANCE PERIOD IS REASONABLE, AND IT MAY BE EXTENDED. Schedule 5
--      clause 27 requires a reasonable period. A council may give somebody
--      longer, which is its own decision; it may not shorten the period it has
--      already given, which would be a fresh order without a fresh notice.
--
--   7. THE COUNCIL MAY DO THE WORK, AND THAT IS WHERE THIS PRODUCT STOPS. A
--      council that carries out work itself recovers the cost, and that is a
--      charge in the one ledger like every other. But getting onto the land to
--      do it is not this product's: s200 of the Local Government Act prevents a
--      council entering residential premises, and in Bobolas v Waverley Council
--      [2012] NSWCA 126 the entry was authorised by orders the Land and
--      Environment Court made under s678(10). LGERP does not go to court and
--      does not enter anybody's land. What it does is refuse to record work on
--      residential premises without the recipient's recorded consent or the
--      reference of the court order that authorised it.
--
-- =============================================================================
-- WHAT IS DELIBERATELY NOT HERE
-- =============================================================================
-- NO ORDER WORDING SHIPS AS LAW. The catalogue ships the order types a council
-- works with, each naming its Act and its provision, and every row ships
-- UNCONFIRMED. An order cannot be given from an unconfirmed row. One tick per
-- row, done once by somebody at the council, is what makes the council the
-- author of its own citations instead of this product: a provision renumbered
-- by an amending Act is a citation that is wrong on a document somebody relies
-- on, and a product that asserted it would be asserting law it cannot know is
-- current. See db/seed/0163_order_reference.sql for the whole argument.
--
-- NO APPEAL WINDOW IS BUILT IN. An appeal against an order goes to the Land and
-- Environment Court in Class 1 of its jurisdiction, and the time to lodge one
-- is in the Act. The number of days the council states on its own orders is a
-- SETTING, entered by the council from the Act as in force, and the product
-- prints the council's figure rather than one of its own.
--
-- Additive and idempotent.
-- =============================================================================

-- Numbering. An order number is quoted on the telephone, written on the
-- document and cited in court, so it comes from the shared generator.
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('ORDER_NUMBER', 'Regulatory Order Number', 'ORD', 1, 6)
ON CONFLICT (code) DO NOTHING;

/* A fee module of its own, beside Penalty Notices, because the money this
   module raises is of one kind: the cost of work the council carried out
   because somebody did not. It is not an adopted fee and it is not a penalty.
   It is a debt for work done, and a group of its own is what lets a finance
   team see all of it together. */
INSERT INTO property.fee_module (code, name, sort_order) VALUES
  ('orders', 'Regulatory Orders & Notices', 137)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1. THE ORDER CATALOGUE
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * One row per kind of order this council gives, in the council's own list.
 *
 * `act` and `provision` are separate columns because an order has to name both
 * on its face, and because a council's periodic review of its order list is
 * done one Act at a time.
 *
 * `notice_required` IS THE LOAD-BEARING COLUMN. It decides whether this product
 * will let an order be given without a notice of intention first, so it is a
 * council's own reading of its own Act recorded against its own row, and it
 * defaults to TRUE: the safe answer, and the right answer for almost every
 * order. A council that marks a row exempt has to say under what, which is what
 * `notice_exemption` is for.
 *
 * `confirmed_at` is why an order cannot be given from a row nobody has looked
 * at. See the header.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.order_type (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE,
  name             text NOT NULL,
  /** lg_act | epa_act | other. Which Act the power comes from. `other` is real:
   *  a council gives orders under the Protection of the Environment Operations
   *  Act, the Food Act, the Swimming Pools Act and the Roads Act as well. */
  act              text NOT NULL DEFAULT 'lg_act',
  /** The provision as the council states it on the document, in the council's
   *  own words: "s124 order 18", "Sch 5 Part 1 cl 2", "s661". Free text on
   *  purpose, because the shape of a citation differs by Act and because this
   *  product does not get to tell a council how to cite its own power. */
  provision        text,
  /** WHAT THE ORDER REQUIRES: the "to do what" column of the Act's own table. */
  requires_what    text,
  /** WHEN IT MAY BE GIVEN: the circumstances column. Carried because it is what
   *  the grounds on an actual order have to answer to. */
  circumstances    text,
  /** TRUE means a notice of intention must be served and its period closed
   *  before an order of this kind may be given. See the header. */
  notice_required  boolean NOT NULL DEFAULT true,
  /** Where notice_required is false, under what. NOT NULL in that case: an
   *  exemption nobody can name is an exemption nobody can defend. */
  notice_exemption text,
  /** The council's own default periods for this kind of order, in days. Both
   *  overridable on the individual order, because "reasonable" is decided case
   *  by case and a default that could not be changed would be the product
   *  deciding it. */
  default_representation_days integer,
  default_comply_days         integer,
  /** WHO AT THE COUNCIL GIVES THIS KIND. Recorded for the council's own
   *  delegation register; it does not gate anything, because the permission
   *  does that. */
  delegated_to     text,
  guidance         text,
  /** THE CONFIRMATION. NULL means nobody at this council has checked this row
   *  against the Act, and an order cannot be given from it. */
  confirmed_at     timestamptz,
  confirmed_by     uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  confirmed_by_name text,
  is_active        boolean NOT NULL DEFAULT true,
  seq              integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_type_act_chk CHECK (act IN ('lg_act', 'epa_act', 'other')),
  CONSTRAINT order_type_name_chk CHECK (btrim(name) <> ''),
  /* An exemption from the notice of intention that nobody can name. */
  CONSTRAINT order_type_exemption_chk
    CHECK (notice_required OR btrim(COALESCE(notice_exemption, '')) <> ''),
  CONSTRAINT order_type_rep_days_chk
    CHECK (default_representation_days IS NULL OR default_representation_days BETWEEN 1 AND 365),
  CONSTRAINT order_type_comply_days_chk
    CHECK (default_comply_days IS NULL OR default_comply_days BETWEEN 1 AND 3650),
  /* A confirmation with nobody's name on it is not a confirmation. */
  CONSTRAINT order_type_confirmed_chk
    CHECK (confirmed_at IS NULL OR btrim(COALESCE(confirmed_by_name, '')) <> '')
);
CREATE INDEX IF NOT EXISTS idx_order_type_act ON property.order_type (act, seq);
DROP TRIGGER IF EXISTS trg_order_type_ts ON property.order_type;
CREATE TRIGGER trg_order_type_ts BEFORE INSERT OR UPDATE ON property.order_type
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
/* AUDITED, because the catalogue decides whether an order may be given at all
   and under what provision. A row quietly edited after an order was given off
   it is the first thing anybody asks about when that order is challenged. */
DROP TRIGGER IF EXISTS trg_audit_order_type ON property.order_type;
CREATE TRIGGER trg_audit_order_type
  AFTER INSERT OR UPDATE OR DELETE ON property.order_type
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 2. THE ORDER ITSELF, WHICH BEGINS LIFE AS A NOTICE OF INTENTION
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * ONE ROW, WITH STAGES. The notice of intention and the order are not two
 * records: they are one matter at two points in its life, and splitting them
 * into two tables is how a product comes to have a notice of intention nobody
 * ever decided and an order nobody can tie back to the notice that preceded it.
 * Same decision as the dangerous dog declaration in migration 0319, for the
 * same reason, and it is the reason the objection period can be enforced at
 * all.
 *
 * STAGE is the legal position. COMPLIANCE is the factual outcome, and it is
 * meaningless until the order has actually been given, which a constraint says.
 * Keeping them in one column is how "complied" ends up looking like a reason
 * the order was never given.
 *
 *   intention   PROPOSED. The matter is open and no order has been given. Where
 *               the type requires a notice of intention this is also the stage
 *               in which it is served and the representations period runs, and
 *               `intention_served_at` is what says whether it has gone out yet.
 *   given       the order has been given
 *   not_given   after considering representations the council decided not to
 *   withdrawn   the notice of intention was withdrawn before any order
 *   revoked     the order was revoked by the council after it was given
 *   set_aside   the order was set aside on appeal
 *
 * THE SNAPSHOT COLUMNS. `act`, `provision` and `requires_what` are copied from
 * the catalogue when the matter is created and are never refreshed from it. A
 * council that corrects a citation next year must not thereby change what a
 * document served last year said, because the document is the thing somebody
 * relied on and the register is supposed to be the council's record of it.
 * Same reasoning as `served_on_name` on the service table below.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.regulatory_order (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number     text NOT NULL UNIQUE,
  order_type_id    uuid NOT NULL REFERENCES property.order_type(id) ON DELETE RESTRICT,
  stage            text NOT NULL DEFAULT 'intention',
  /** NULL until the order is given. pending | complied | part_complied |
   *  not_complied. */
  compliance       text,

  -- ---- the snapshot. See the header ----
  act              text NOT NULL,
  provision        text,
  requires_what    text,

  -- ---- where, and about what ----
  /** Nullable: an order can be about land that is not on the register, a
   *  vehicle, or a thing in a public place. `location_text` always says where. */
  property_id      uuid REFERENCES property.property(id) ON DELETE SET NULL,
  location_text    text,

  -- ---- who it is given to ----
  /** The recipient where they are on the resident register. Nullable, because
   *  an occupier very often is not, and ON DELETE SET NULL so that erasing a
   *  resident cannot destroy the council's record of an order it served. */
  customer_id      uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  /** The name as it goes on the document. NOT NULL: an order addressed to
   *  nobody is not an order. A snapshot, deliberately. */
  recipient_name   text NOT NULL,
  recipient_kind   text NOT NULL DEFAULT 'person',
  /** owner | occupier | builder | certifier | operator | agent | other. WHICH
   *  capacity, because the owner and the occupier of one lot are two
   *  recipients and may be given different orders about the same thing. */
  recipient_role   text,
  recipient_address text,

  -- ---- the substance ----
  /** THE CIRCUMSTANCES RELIED ON: why the power is enlivened. */
  grounds          text,
  /** THE OPERATIVE WORDS: what the recipient must do or stop doing. Without
   *  them the document is a letterhead and a date. */
  terms            text,
  /** THE REASONS, given WITH the order. See point 4 in the header. */
  reasons          text,

  -- ---- the emergency path ----
  is_emergency     boolean NOT NULL DEFAULT false,
  emergency_grounds text,

  -- ---- the notice of intention ----
  intention_served_at   timestamptz,
  representations_close_on date,
  /** The terms AS PROPOSED in the notice of intention, kept so that a modified
   *  order can be shown against what the person was told was coming. */
  proposed_terms   text,
  proposed_comply_by date,

  -- ---- the decision after representations (EP&A Sch 5 cl 15) ----
  /** as_proposed | modified | not_given. NULL where no representation was made
   *  or the matter has not got there yet. */
  representation_outcome text,
  representation_decided_at timestamptz,
  representation_decided_by uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  /** What changed, where the outcome was `modified`. The recipient is entitled
   *  to know the order they got is not the one they were shown. */
  modification_detail text,

  -- ---- the order ----
  given_at         timestamptz,
  given_by         uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  given_by_name    text,
  comply_by        date,
  /** An extension, which is the council's own decision and may only move the
   *  date outwards. The original stays in `comply_by` so the council can show
   *  what it first required. */
  extended_to      date,
  extension_reason text,

  -- ---- what happened ----
  complied_at      timestamptz,
  compliance_detail text,
  withdrawn_at     timestamptz,
  withdrawal_reason text,
  revoked_at       timestamptz,
  revocation_reason text,
  not_given_at     timestamptz,
  not_given_reason text,

  -- ---- the appeal (Land and Environment Court, Class 1) ----
  appeal_lodged_at date,
  /** upheld | set_aside | varied | withdrawn */
  appeal_outcome   text,
  appeal_detail    text,

  -- ---- what it is connected to ----
  /** WHERE IT CAME FROM. An order very often starts with a neighbour's
   *  complaint, and this is the link to it.
   *
   *  THE COMPLAINANT IS NEVER SHOWN TO THE RECIPIENT. That is the whole reason
   *  this column is worth a comment: it exists for the council's own file, so
   *  the officer can get back to the request that started the matter, and NO
   *  RESIDENT ROUTE PROJECTS IT. A recipient who can see which service request
   *  produced the order against them can work out who reported them, and in a
   *  neighbour dispute that is the fact that escalates it. db/orderstest.js
   *  asserts the resident projection carries nothing from here. */
  service_request_id uuid REFERENCES property.service_request(id) ON DELETE SET NULL,
  /** The development application, where the order is about one. */
  da_id            uuid REFERENCES property.da_application(id) ON DELETE SET NULL,
  /** THE FOLLOW-UP PENALTY NOTICE, where failing to comply was itself an
   *  offence. One order, one notice: a second notice for the same failure is a
   *  second notice for the same offence. */
  infringement_id  uuid REFERENCES property.infringement(id) ON DELETE SET NULL,

  notes            text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT reg_order_stage_chk
    CHECK (stage IN ('intention', 'given', 'not_given', 'withdrawn', 'revoked', 'set_aside')),
  CONSTRAINT reg_order_compliance_chk
    CHECK (compliance IS NULL OR compliance IN ('pending', 'complied', 'part_complied', 'not_complied')),
  CONSTRAINT reg_order_act_chk CHECK (act IN ('lg_act', 'epa_act', 'other')),
  CONSTRAINT reg_order_recipient_name_chk CHECK (btrim(recipient_name) <> ''),
  CONSTRAINT reg_order_recipient_kind_chk CHECK (recipient_kind IN ('person', 'organisation')),
  CONSTRAINT reg_order_recipient_role_chk
    CHECK (recipient_role IS NULL OR recipient_role IN
      ('owner', 'occupier', 'builder', 'certifier', 'operator', 'agent', 'other')),
  /* POINT 4 IN THE HEADER. An order with no reasons is unlawful, so the
     database will not hold one. */
  CONSTRAINT reg_order_reasons_chk
    CHECK (stage <> 'given' OR btrim(COALESCE(reasons, '')) <> ''),
  /* An order given with no operative words is a letterhead. */
  CONSTRAINT reg_order_terms_chk
    CHECK (stage <> 'given' OR btrim(COALESCE(terms, '')) <> ''),
  /* An order that was given has a date it was given and a date to comply by. */
  CONSTRAINT reg_order_given_chk
    CHECK (stage <> 'given' OR (given_at IS NOT NULL AND comply_by IS NOT NULL)),
  /* A compliance period that ended before the order was given never existed. */
  CONSTRAINT reg_order_comply_after_chk
    CHECK (comply_by IS NULL OR given_at IS NULL OR comply_by >= given_at::date),
  /* AN EXTENSION ONLY EVER MOVES THE DATE OUTWARDS. Shortening a period a
     person has already been given is a fresh order without a fresh notice. */
  CONSTRAINT reg_order_extension_chk
    CHECK (extended_to IS NULL OR (comply_by IS NOT NULL AND extended_to > comply_by)),
  CONSTRAINT reg_order_extension_reason_chk
    CHECK (extended_to IS NULL OR btrim(COALESCE(extension_reason, '')) <> ''),
  /* The emergency path demands the grounds in writing. See point 2. */
  CONSTRAINT reg_order_emergency_chk
    CHECK (NOT is_emergency OR btrim(COALESCE(emergency_grounds, '')) <> ''),
  /* A representations period that closed before the notice was served. */
  CONSTRAINT reg_order_rep_close_chk
    CHECK (representations_close_on IS NULL OR intention_served_at IS NULL
           OR representations_close_on >= intention_served_at::date),
  CONSTRAINT reg_order_rep_outcome_chk
    CHECK (representation_outcome IS NULL
           OR representation_outcome IN ('as_proposed', 'modified', 'not_given')),
  /* A modification nobody described. */
  CONSTRAINT reg_order_modification_chk
    CHECK (representation_outcome <> 'modified' OR btrim(COALESCE(modification_detail, '')) <> ''),
  /* Each of the three ways a matter ends needs its reason. A council is asked
     why it withdrew, why it revoked and why it decided not to give one, and in
     all three cases the answer is the record or there is no answer. */
  CONSTRAINT reg_order_withdrawn_chk
    CHECK ((withdrawn_at IS NULL) = (withdrawal_reason IS NULL)),
  CONSTRAINT reg_order_revoked_chk
    CHECK ((revoked_at IS NULL) = (revocation_reason IS NULL)),
  CONSTRAINT reg_order_not_given_chk
    CHECK ((not_given_at IS NULL) = (not_given_reason IS NULL)),
  /* Compliance is a fact about an order that exists. */
  CONSTRAINT reg_order_compliance_stage_chk
    CHECK (compliance IS NULL OR stage IN ('given', 'revoked', 'set_aside')),
  CONSTRAINT reg_order_appeal_outcome_chk
    CHECK (appeal_outcome IS NULL
           OR appeal_outcome IN ('upheld', 'set_aside', 'varied', 'withdrawn'))
);
CREATE INDEX IF NOT EXISTS idx_reg_order_stage ON property.regulatory_order (stage);
CREATE INDEX IF NOT EXISTS idx_reg_order_type ON property.regulatory_order (order_type_id);
CREATE INDEX IF NOT EXISTS idx_reg_order_property ON property.regulatory_order (property_id)
  WHERE property_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_reg_order_customer ON property.regulatory_order (customer_id)
  WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_reg_order_comply ON property.regulatory_order
  (COALESCE(extended_to, comply_by)) WHERE stage = 'given';
CREATE INDEX IF NOT EXISTS idx_reg_order_sr ON property.regulatory_order (service_request_id)
  WHERE service_request_id IS NOT NULL;
DROP TRIGGER IF EXISTS trg_reg_order_ts ON property.regulatory_order;
CREATE TRIGGER trg_reg_order_ts BEFORE INSERT OR UPDATE ON property.regulatory_order
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_reg_order ON property.regulatory_order;
CREATE TRIGGER trg_audit_reg_order
  AFTER INSERT OR UPDATE OR DELETE ON property.regulatory_order
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* ONE FOLLOW-UP PENALTY NOTICE PER ORDER. Partial, because almost every order
   has none, and NULL does not collide with itself. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_reg_order_infringement
  ON property.regulatory_order (infringement_id) WHERE infringement_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. THE REPRESENTATIONS
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * What the person said when they were told the order was coming.
 *
 * ONE ROW PER REPRESENTATION, and each one carries whether it was CONSIDERED,
 * by whom and when. The decision that follows belongs to the order (clause 15,
 * on the row above); what belongs here is the evidence that each thing said was
 * actually read, because "the council did not consider my representations" is
 * the ground an order is set aside on and the council's answer to it is this
 * table or nothing.
 *
 * `channel` carries `portal` because a resident can make one in their own app.
 * That is the point of the resident side of this module: a person given fourteen
 * days to say something should not have to find the right email address inside
 * the fourteen days.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.order_representation (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id       uuid NOT NULL REFERENCES property.regulatory_order(id) ON DELETE CASCADE,
  /** The name of the person who made it, as they gave it. A snapshot. */
  made_by_name   text NOT NULL,
  /** counter | post | email | telephone | portal | in_person */
  channel        text NOT NULL DEFAULT 'post',
  made_at        timestamptz NOT NULL DEFAULT now(),
  /** WHAT THEY SAID. NOT NULL: a representation with no content recorded is a
   *  tick in a box saying somebody rang. */
  detail         text NOT NULL,
  /** LATE IS NOT THE SAME AS ABSENT. A representation made after the period
   *  closed is still recorded and still shown, and whether to consider it is
   *  the council's decision rather than a row this product declines to keep. */
  is_late        boolean NOT NULL DEFAULT false,
  considered_at  timestamptz,
  considered_by  uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  considered_by_name text,
  consideration_note text,
  /** The resident who made it, where it came through the portal. */
  customer_id    uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_rep_name_chk CHECK (btrim(made_by_name) <> ''),
  CONSTRAINT order_rep_detail_chk CHECK (btrim(detail) <> ''),
  CONSTRAINT order_rep_channel_chk
    CHECK (channel IN ('counter', 'post', 'email', 'telephone', 'portal', 'in_person')),
  /* A consideration with nobody's name on it did not happen. */
  CONSTRAINT order_rep_considered_chk
    CHECK (considered_at IS NULL OR btrim(COALESCE(considered_by_name, '')) <> '')
);
CREATE INDEX IF NOT EXISTS idx_order_rep_order ON property.order_representation (order_id);
DROP TRIGGER IF EXISTS trg_order_rep_ts ON property.order_representation;
CREATE TRIGGER trg_order_rep_ts BEFORE INSERT OR UPDATE ON property.order_representation
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_order_rep ON property.order_representation;
CREATE TRIGGER trg_audit_order_rep
  AFTER INSERT OR UPDATE OR DELETE ON property.order_representation
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 4. SERVICE: WHO GOT WHICH DOCUMENT, WHERE, WHEN AND HOW
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * `what` is the column that makes this table different from the one migration
 * 0231 built for development applications. An order matter produces MORE THAN
 * ONE document to serve: the notice of intention, then the order, then an
 * extension or a revocation if either happens. Each is served, each on
 * everybody who has to get it, and each service is its own proof.
 *
 * Every column that makes this evidence is nullable EXCEPT the name, because an
 * officer records what they know when they know it. What this schema makes
 * impossible is a service record with nobody in it.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.order_service (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id       uuid NOT NULL REFERENCES property.regulatory_order(id) ON DELETE CASCADE,
  /** intention | order | extension | revocation */
  what           text NOT NULL DEFAULT 'order',
  served_on_name text NOT NULL,
  served_on_kind text NOT NULL DEFAULT 'person',
  /** owner | occupier | builder | certifier | operator | agent | other */
  served_on_role text,
  /** WHERE it was served. Not the property address by default: an owner is
   *  frequently served at a postal address in another state. */
  service_address text,
  served_date    date,
  served_time    time,
  /** personal | post | affixed | email | agent. The method decides what has to
   *  be proved, so it is checked rather than free text. */
  method         text,
  served_by_name text,
  /** The document, where one was generated. A property.attachment row like
   *  every other document in this product. */
  attachment_id  uuid REFERENCES property.attachment(id) ON DELETE SET NULL,
  notes          text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_service_name_chk CHECK (btrim(served_on_name) <> ''),
  CONSTRAINT order_service_what_chk
    CHECK (what IN ('intention', 'order', 'extension', 'revocation')),
  CONSTRAINT order_service_kind_chk CHECK (served_on_kind IN ('person', 'organisation')),
  CONSTRAINT order_service_role_chk
    CHECK (served_on_role IS NULL OR served_on_role IN
      ('owner', 'occupier', 'builder', 'certifier', 'operator', 'agent', 'other')),
  CONSTRAINT order_service_method_chk
    CHECK (method IS NULL OR method IN ('personal', 'post', 'affixed', 'email', 'agent'))
);
CREATE INDEX IF NOT EXISTS idx_order_service_order ON property.order_service (order_id, what);
DROP TRIGGER IF EXISTS trg_order_service_ts ON property.order_service;
CREATE TRIGGER trg_order_service_ts BEFORE INSERT OR UPDATE ON property.order_service
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_order_service ON property.order_service;
CREATE TRIGGER trg_audit_order_service
  AFTER INSERT OR UPDATE OR DELETE ON property.order_service
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 5. THE INSPECTION THAT DECIDES WHETHER IT WAS COMPLIED WITH
-- ---------------------------------------------------------------------------
/* An order is complied with or it is not, and that is a finding somebody made
 * by going and looking. The order's own `compliance` column is the current
 * answer; this table is how the council arrived at it, and the reason a
 * sequence of partial compliance can be shown rather than only the last word on
 * it. `next_inspection_on` is what puts a matter on somebody's list instead of
 * leaving it to be remembered. */
CREATE TABLE IF NOT EXISTS property.order_inspection (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id       uuid NOT NULL REFERENCES property.regulatory_order(id) ON DELETE CASCADE,
  inspected_on   date NOT NULL DEFAULT current_date,
  officer_id     uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  officer_name   text,
  /** complied | part_complied | not_complied | could_not_inspect. The fourth is
   *  real and is not a failure to comply: an officer who could not get to the
   *  back yard has found nothing, and recording that as non-compliance is how a
   *  council comes to prosecute on an inspection that never happened. */
  found          text NOT NULL,
  detail         text,
  next_inspection_on date,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_insp_found_chk
    CHECK (found IN ('complied', 'part_complied', 'not_complied', 'could_not_inspect')),
  /* A finding of anything other than full compliance with nothing said about
     what was found is the inspection record that cannot be relied on later. */
  CONSTRAINT order_insp_detail_chk
    CHECK (found = 'complied' OR btrim(COALESCE(detail, '')) <> '')
);
CREATE INDEX IF NOT EXISTS idx_order_insp_order ON property.order_inspection (order_id, inspected_on DESC);
CREATE INDEX IF NOT EXISTS idx_order_insp_next ON property.order_inspection (next_inspection_on)
  WHERE next_inspection_on IS NOT NULL;
DROP TRIGGER IF EXISTS trg_order_insp_ts ON property.order_inspection;
CREATE TRIGGER trg_order_insp_ts BEFORE INSERT OR UPDATE ON property.order_inspection
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_order_insp ON property.order_inspection;
CREATE TRIGGER trg_audit_order_insp
  AFTER INSERT OR UPDATE OR DELETE ON property.order_inspection
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 6. THE WORK THE COUNCIL DID ITSELF, AND WHAT IT COST
-- ---------------------------------------------------------------------------
/* ===========================================================================
 * POINT 7 IN THE HEADER, and the part of this module that most needs its
 * reasoning written down.
 *
 * A council whose order is not complied with may carry out the work and recover
 * what it cost. The recovery is a `property.fee_charge` like every other debt
 * in this product, so it is receipted at the counter, paid by card in the
 * resident app, chased by the debtors run and written off through the same
 * delegation. None of that needed building.
 *
 * WHAT NEEDED BUILDING IS THE REFUSAL. Getting onto the land is not this
 * product's to arrange. Section 200 of the Local Government Act prevents a
 * council from entering residential premises, and in Bobolas v Waverley Council
 * [2012] NSWCA 126 the entry that let Waverley clear the rubbish was authorised
 * by orders the Land and Environment Court made under s678(10). So:
 *
 *   `entry_basis` has to say how the council got on, and
 *   `court_order_reference` is NOT NULL when the basis is a court order, and
 *   the service refuses work recorded against a RESIDENTIAL property on the
 *   basis `not_residential`, because the property register says otherwise.
 *
 * LGERP does not go to court, does not obtain an order and does not enter
 * anybody's land. It records which of those happened, and it will not let a
 * council's own file say the entry was lawful when the file does not say why.
 * ========================================================================= */
CREATE TABLE IF NOT EXISTS property.order_work (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id       uuid NOT NULL REFERENCES property.regulatory_order(id) ON DELETE CASCADE,
  /** WHAT WAS DONE. NOT NULL: a cost with no description of the work is an
   *  invoice a recipient will not pay and a council cannot defend. */
  description    text NOT NULL,
  carried_out_on date NOT NULL DEFAULT current_date,
  /** Who did it. A contractor's name, or the council's own crew. */
  carried_out_by text,
  /** consent | court_order | not_residential | public_land. How the council got
   *  onto the land. See the header. */
  entry_basis    text NOT NULL,
  /** The reference of the court order that authorised the entry, and the date
   *  of it. NOT NULL where the basis is a court order. */
  court_order_reference text,
  court_order_date date,
  /** Where the basis is consent: who consented and when. */
  consent_from_name text,
  consent_given_on date,
  /** WHAT IT COST, which is what is recovered. */
  cost           numeric(12,2) NOT NULL DEFAULT 0,
  /** The charge raised for it. NULL until it is raised, and raising it twice is
   *  refused by the service. */
  fee_charge_id  uuid REFERENCES property.fee_charge(id) ON DELETE SET NULL,
  notes          text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_work_desc_chk CHECK (btrim(description) <> ''),
  CONSTRAINT order_work_cost_chk CHECK (cost >= 0),
  CONSTRAINT order_work_basis_chk
    CHECK (entry_basis IN ('consent', 'court_order', 'not_residential', 'public_land')),
  CONSTRAINT order_work_court_chk
    CHECK (entry_basis <> 'court_order' OR btrim(COALESCE(court_order_reference, '')) <> ''),
  CONSTRAINT order_work_consent_chk
    CHECK (entry_basis <> 'consent' OR btrim(COALESCE(consent_from_name, '')) <> '')
);
CREATE INDEX IF NOT EXISTS idx_order_work_order ON property.order_work (order_id);
CREATE INDEX IF NOT EXISTS idx_order_work_charge ON property.order_work (fee_charge_id)
  WHERE fee_charge_id IS NOT NULL;
DROP TRIGGER IF EXISTS trg_order_work_ts ON property.order_work;
CREATE TRIGGER trg_order_work_ts BEFORE INSERT OR UPDATE ON property.order_work
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_order_work ON property.order_work;
CREATE TRIGGER trg_audit_order_work
  AFTER INSERT OR UPDATE OR DELETE ON property.order_work
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 7. THE HISTORY
-- ---------------------------------------------------------------------------
/* The dated record of what happened to one matter, in one place, in the order
 * it happened. It is the evidence of WHEN each step occurred, which is what
 * every argument about an order turns on, so it is append-only in practice: the
 * service writes rows and nothing edits them. */
CREATE TABLE IF NOT EXISTS property.order_event (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id       uuid NOT NULL REFERENCES property.regulatory_order(id) ON DELETE CASCADE,
  /** created | intention_served | representation | considered | decided | given
   *  | served | inspected | extended | complied | not_complied | work | charged
   *  | withdrawn | revoked | not_given | appeal | penalty | note */
  kind           text NOT NULL,
  detail         text,
  officer_id     uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  officer_name   text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_event_kind_chk CHECK (btrim(kind) <> '')
);
CREATE INDEX IF NOT EXISTS idx_order_event_order ON property.order_event (order_id, created_at DESC);
DROP TRIGGER IF EXISTS trg_order_event_ts ON property.order_event;
CREATE TRIGGER trg_order_event_ts BEFORE INSERT OR UPDATE ON property.order_event
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- ---------------------------------------------------------------------------
-- 8. THE SETTINGS
-- ---------------------------------------------------------------------------
/* A singleton, one row with id = 1, enforced by a check constraint.
 *
 * `appeal_window_days` is the figure the council states on its own orders,
 * taken by the council from the Act as in force. It is NULLABLE and ships NULL:
 * an order printed with an appeal period this product invented would be worse
 * than one that says nothing, and the screen says where the figure comes from.
 *
 * `representation_floor_days` is the one figure here that is a FLOOR rather
 * than a default. A council may give somebody longer than its own default to
 * make representations; a council that gives somebody two days has not given
 * them an opportunity, and the module refuses a period under the floor the
 * council itself set. */
CREATE TABLE IF NOT EXISTS property.order_settings (
  id                        integer PRIMARY KEY DEFAULT 1,
  default_representation_days integer NOT NULL DEFAULT 14,
  representation_floor_days   integer NOT NULL DEFAULT 7,
  default_comply_days         integer NOT NULL DEFAULT 28,
  /** How many days before a compliance date the matter appears on the worklist. */
  followup_lead_days          integer NOT NULL DEFAULT 7,
  /** Whether a recipient may lodge representations in the resident app. On by
   *  default: a person given fourteen days to respond should not have to find
   *  the right mailbox inside the fourteen. */
  portal_representations      boolean NOT NULL DEFAULT true,
  /** The council's own figure, from the Act. See the header. NULL ships. */
  appeal_window_days          integer,
  /** The sentence printed on an order about appealing it, in the council's own
   *  words. */
  appeal_wording              text,
  /** The sentence printed about the council carrying out the work and
   *  recovering the cost. */
  recovery_wording            text,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_settings_singleton_chk CHECK (id = 1),
  CONSTRAINT order_settings_rep_chk CHECK (default_representation_days BETWEEN 1 AND 365),
  CONSTRAINT order_settings_floor_chk CHECK (representation_floor_days BETWEEN 1 AND 365),
  CONSTRAINT order_settings_comply_chk CHECK (default_comply_days BETWEEN 1 AND 3650),
  CONSTRAINT order_settings_lead_chk CHECK (followup_lead_days BETWEEN 0 AND 180),
  CONSTRAINT order_settings_appeal_chk
    CHECK (appeal_window_days IS NULL OR appeal_window_days BETWEEN 1 AND 365),
  /* A default under the council's own floor is a default that cannot be used. */
  CONSTRAINT order_settings_default_above_floor_chk
    CHECK (default_representation_days >= representation_floor_days)
);
INSERT INTO property.order_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
DROP TRIGGER IF EXISTS trg_order_settings_ts ON property.order_settings;
CREATE TRIGGER trg_order_settings_ts BEFORE INSERT OR UPDATE ON property.order_settings
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_order_settings ON property.order_settings;
CREATE TRIGGER trg_audit_order_settings
  AFTER INSERT OR UPDATE OR DELETE ON property.order_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id');

-- ---------------------------------------------------------------------------
-- 9. THE PERMISSIONS
-- ---------------------------------------------------------------------------
/* FOUR, AND EACH OF THE LAST THREE IS A DELEGATION RATHER THAN A TIER.
 *
 *   orders.view      read the register. Derived for every GET.
 *   orders.edit      open a matter, serve a notice of intention, record a
 *                    representation, record service, record an inspection.
 *                    Derived for every other write.
 *   orders.give      GIVE THE ORDER, extend it, revoke it, withdraw it, and
 *                    decide not to give one. This is the statutory decision and
 *                    it is delegated by name under the council's instrument.
 *   orders.work      record work the council carried out and raise the charge
 *                    for it. A separate delegation because it commits the
 *                    council to spending money and then billing a resident for
 *                    it, which is not the same authority as giving an order.
 *   orders.config    the catalogue and the settings. CONFIRMING A CATALOGUE ROW
 *                    sits here, because confirming a citation against the Act is
 *                    the act of a person who is entitled to say what the
 *                    council's power is.
 *
 * ---- WHO IS GIVEN WHAT HERE ------------------------------------------------
 * The READ goes to every role that can already see the planning register or the
 * permit register, because those are the officers whose work produces orders.
 *
 * NONE OF THE OTHER FOUR IS GRANTED TO ANYTHING. Authority to give an order is
 * delegated by name, and a migration that handed it to a role because the role
 * sounded about right would be a product deciding a council's delegations for
 * it. An administrator gives them out in Administration, Users & Roles, to the
 * people the instrument of delegation names.
 *
 * `parking_officer` is deliberately absent, for the reason migration 0318 wrote
 * down: that role exists to hold ONE permission, and appending anything to it
 * would quietly undo the reason it exists. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'orders.view')
 WHERE ('planning.view' = ANY(permissions) OR 'permits.view' = ANY(permissions))
   AND NOT ('orders.view' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));
