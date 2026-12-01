-- =============================================================================
-- 0316  One fewer permit for each off-street space, and a permit that can be
--       replaced when it is lost.
--
-- TWO GAPS, both found by setting up a real council's published scheme and
-- discovering the module could not hold it.
--
-- ---------------------------------------------------------------------------
-- 1. A FOURTH ANSWER TO OFF-STREET PARKING
-- ---------------------------------------------------------------------------
-- The module had three:
--
--   ignore     the scheme does not care how many spaces a property has
--   disclose   ask, record it, and let an officer see it
--   refuse     no permit at all where there is any off-street parking
--   reduce     ONE FEWER PERMIT FOR EACH OFF-STREET SPACE          (new)
--
-- The difference between `refuse` and `reduce` is the difference between a
-- scheme that says "a garage means no permit" and one that says "a garage means
-- one permit instead of two". Both are run in NSW, the second more widely, and
-- with only `refuse` available the second had to be modelled as the first:
-- wrong in the direction that matters, refusing a household entitled to one.
--
-- NOT attributed to any particular council here, and not seeded anywhere. The
-- published schemes that have an off-street rule at all tend to publish the
-- STRICTER one and publish it for a handful of named streets, which the area
-- exception carries as `refuse`. This value exists because the shape is real
-- and a council configuring its own scheme needs it, not because a page was
-- read as saying so.
--
-- ---------------------------------------------------------------------------
-- 2. A PERMIT THAT CAN BE REPLACED
-- ---------------------------------------------------------------------------
-- A council publishing a "Replacement permit" fee had nowhere to put it in
-- this module, because every parking fee row was priced by which of the
-- household's permits it was. A replacement is not the household's third
-- permit: it is the same permit, printed again, because the first one was lost,
-- stolen or destroyed.
--
-- So a fee row gains a PURPOSE, and a permit gains a REPLACEMENT SEQUENCE.
-- What is deliberately NOT re-minted is the display code: it is on an
-- infringement notice, in an officer's notes and in the permit register, and a
-- permit whose public identifier changed when a sticker was reprinted would
-- break every one of those. What IS re-minted is the CHECK CODE, which is the
-- whole security point: the lost permit is a piece of paper somebody else now
-- holds, and the code on it validated the permit offline.
-- =============================================================================

ALTER TABLE property.parking_type DROP CONSTRAINT IF EXISTS parking_type_offstreet_chk;
ALTER TABLE property.parking_type
  ADD CONSTRAINT parking_type_offstreet_chk
  CHECK (offstreet_rule = ANY (ARRAY['ignore', 'disclose', 'refuse', 'reduce']));

ALTER TABLE property.parking_entitlement DROP CONSTRAINT IF EXISTS parking_entitlement_offstreet_chk;
ALTER TABLE property.parking_entitlement
  ADD CONSTRAINT parking_entitlement_offstreet_chk
  CHECK (offstreet_rule IS NULL
         OR offstreet_rule = ANY (ARRAY['ignore', 'disclose', 'refuse', 'reduce']));

-- ---------------------------------------------------------------------------
-- WHAT A FEE ROW IS FOR
-- ---------------------------------------------------------------------------
/* Three kinds of parking fee row now, and each is governed by its own
   uniqueness rule rather than by one rule claiming the others' rows:

     purpose='permit', book_passes NULL      a household sequence tier
     purpose='permit', book_passes NOT NULL  a visitor book option
     purpose='replacement'                   the price of reprinting a permit

   A replacement is priced ONCE per type (with a concession variant where a
   council sets one), not per household sequence: a resident who loses their
   second permit is not charged the second permit's price to have it reprinted,
   and a council that tried to express the reprint fee as a sequence tier would
   have been pricing the household's third permit instead. */
ALTER TABLE property.parking_fee
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'permit';

DO $$ BEGIN
  ALTER TABLE property.parking_fee ADD CONSTRAINT parking_fee_purpose_chk
    CHECK (purpose = ANY (ARRAY['permit', 'replacement']));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

/* A replacement fee is not a book option, because a book of replacements is
   not a thing any council sells. */
DO $$ BEGIN
  ALTER TABLE property.parking_fee ADD CONSTRAINT parking_fee_replacement_chk
    CHECK (purpose <> 'replacement' OR book_passes IS NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMENT ON COLUMN property.parking_fee.purpose IS
  'What this price is for: ''permit'' is the permit itself, priced by household sequence or by book size; ''replacement'' is the fee to reprint a permit that has been lost, stolen or destroyed, which is one price per type rather than one per sequence.';

/* The household-sequence rule now applies only to rows that ARE household
   sequence tiers. Without this, a replacement fee and a first-permit fee would
   both be (type, 1, false) and the second of them a duplicate key. */
DROP INDEX IF EXISTS property.uq_parking_fee_seq;
CREATE UNIQUE INDEX IF NOT EXISTS uq_parking_fee_seq
  ON property.parking_fee (permit_type_id, from_seq, concession)
  WHERE book_passes IS NULL AND purpose = 'permit';

CREATE UNIQUE INDEX IF NOT EXISTS uq_parking_fee_replacement
  ON property.parking_fee (permit_type_id, concession)
  WHERE purpose = 'replacement';

-- ---------------------------------------------------------------------------
-- DOES THIS COUNCIL POST A PERMIT AT ALL
-- ---------------------------------------------------------------------------
/* THE QUESTION THE REPLACEMENT FEE FORCED. This product's position is that the
   permit is the RECORD: an officer looks a plate up and nothing has to be on
   the windscreen, which is why the resident app says in so many words that
   there is nothing to print. That is the better scheme and it is the default.
   But many NSW councils post a physical permit as well, and a council that
   posts one is a council that gets asked to post another.
   The fee the council charges for that is what this migration makes room
   for, and a reprint only means anything where there is something to reprint.

   So the type says whether a physical permit is issued, FALSE by default, so
   nothing changes for a council running the record-only scheme: no replacement
   is offered, the resident app keeps saying there is nothing to print, and the
   check number stays what it always was, an offline confirmation nobody has to
   use. */
ALTER TABLE property.parking_type
  ADD COLUMN IF NOT EXISTS issues_physical boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN property.parking_type.issues_physical IS
  'Whether the council posts or hands over a physical permit for the windscreen as well as holding the record. False by default, because this product''s enforcement is by registration lookup and nothing needs to be displayed. True is what makes a replacement possible: a reprint only means something where there is something to reprint.';

-- ---------------------------------------------------------------------------
-- A PERMIT, PRINTED AGAIN
-- ---------------------------------------------------------------------------
/* How many times this permit has been reprinted. Zero is the original, and
   the number is printed beside the display code so that a permit found on a
   windscreen can be told from the one that superseded it. */
ALTER TABLE property.parking_permit
  ADD COLUMN IF NOT EXISTS replacement_seq integer NOT NULL DEFAULT 0;

DO $$ BEGIN
  ALTER TABLE property.parking_permit ADD CONSTRAINT parking_permit_replacement_chk
    CHECK (replacement_seq BETWEEN 0 AND 99);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMENT ON COLUMN property.parking_permit.replacement_seq IS
  'How many times this permit has been reprinted. The display code never changes, because it is on infringement notices and in officers'' notes; this number distinguishes the current printing from a superseded one, and the check code is re-minted with each.';

/* WHY A ROW RATHER THAN A COUNTER ALONE. A council charging to replace a permit
   is asked, sooner or later, why a resident was charged twice, and "the counter
   says three" is not an answer. Each replacement is an event with a date, a
   reason in the resident's own words, who asked for it, who did it, and what it
   cost. */
CREATE TABLE IF NOT EXISTS property.parking_permit_replacement (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_id   uuid NOT NULL REFERENCES property.permit(id) ON DELETE CASCADE,
  /* Which printing this produced: 1 is the first replacement. */
  seq         integer NOT NULL,
  /* Why, in the categories a council reports on, and in the resident's words. */
  reason      text NOT NULL,
  note        text,
  /* What was charged for it. Nil is a real answer: a council may replace a
     permit free where it was the council's own error, and a waiver somebody
     decided is not the same as a fee nobody set. */
  fee_amount  numeric(12,2) NOT NULL DEFAULT 0,
  fee_waived  boolean NOT NULL DEFAULT false,
  waive_reason text,
  /* The resident who asked, where they asked through the app themselves. */
  requested_by_customer uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parking_permit_replacement_seq_chk CHECK (seq BETWEEN 1 AND 99),
  CONSTRAINT parking_permit_replacement_reason_chk
    CHECK (reason = ANY (ARRAY['lost', 'stolen', 'damaged', 'not_delivered', 'council_error'])),
  CONSTRAINT parking_permit_replacement_waive_chk
    CHECK (fee_waived = false OR waive_reason IS NOT NULL),
  UNIQUE (permit_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_parking_permit_replacement_permit
  ON property.parking_permit_replacement (permit_id, seq DESC);

DROP TRIGGER IF EXISTS trg_parking_permit_replacement_ts ON property.parking_permit_replacement;
CREATE TRIGGER trg_parking_permit_replacement_ts
  BEFORE INSERT OR UPDATE ON property.parking_permit_replacement
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON TABLE property.parking_permit_replacement IS
  'A permit printed again because the printed one was lost, stolen, damaged or never arrived. One row per reprint, with the reason, the fee and who asked, because a council charging to replace a permit has to be able to say why a resident was charged twice.';
