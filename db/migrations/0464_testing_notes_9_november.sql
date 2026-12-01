-- =============================================================================
-- 0464_testing_notes_9_november.sql
--
-- The staff testing notes of 9 November. Idempotent, and adds only: no row is
-- removed and no council's own setting is overwritten.
--
-- 1. "What is your expected result?" on a complaint, a compliment and a
--    suggestion. Its own column, so an officer reads what the person wants to
--    come of it apart from the story of what happened.
--
-- 2. Waste bookings: each property's allowance of bookings in a calendar year,
--    set per year on Annual Parameters (three or four, depending on the
--    council), and the oversized rule (two or more mattresses, say, uses two of
--    the year's bookings), set per year beside it. NULL allowance means no
--    limit, which is how every council stood before this. The rule is off until
--    a council turns it on. Each booking records how many of the year's
--    bookings it used, so a later change to the rule does not rewrite history.
--
-- 3. The driver licence block: the two follow-up fields are relabelled "State
--    of issue" and "Expiry date", but only where the label is still the one
--    0456 shipped. A council that renamed them keeps its own words.
--
-- 4. ABN Lookup: the Australian Business Register's web service, which fills
--    the business and entity names from an ABN, or finds the ABN from a name.
--    The GUID the register issues is sealed like every other credential (see
--    SECRET_SLOTS). Off until a council enters its GUID and switches it on.
-- =============================================================================

-- 1 ---------------------------------------------------------------------------
ALTER TABLE property.complaint ADD COLUMN IF NOT EXISTS expected_result text;

-- 2 ---------------------------------------------------------------------------
ALTER TABLE property.waste_year_config ADD COLUMN IF NOT EXISTS property_entitlement int;
ALTER TABLE property.waste_year_config ADD COLUMN IF NOT EXISTS oversized_rule boolean NOT NULL DEFAULT false;
ALTER TABLE property.waste_year_config ADD COLUMN IF NOT EXISTS oversized_item text NOT NULL DEFAULT 'Mattress';
ALTER TABLE property.waste_year_config ADD COLUMN IF NOT EXISTS oversized_min_qty int NOT NULL DEFAULT 2;
ALTER TABLE property.waste_year_config ADD COLUMN IF NOT EXISTS oversized_counts_as int NOT NULL DEFAULT 2;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'waste_year_config_entitlement_chk') THEN
    ALTER TABLE property.waste_year_config ADD CONSTRAINT waste_year_config_entitlement_chk
      CHECK (property_entitlement IS NULL OR property_entitlement BETWEEN 0 AND 365);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'waste_year_config_oversized_chk') THEN
    ALTER TABLE property.waste_year_config ADD CONSTRAINT waste_year_config_oversized_chk
      CHECK (oversized_min_qty BETWEEN 1 AND 50 AND oversized_counts_as BETWEEN 1 AND 10);
  END IF;
END $$;

ALTER TABLE property.waste_booking ADD COLUMN IF NOT EXISTS entitlement_units int NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_waste_booking_property_year
  ON property.waste_booking (property_id, collection_date) WHERE status NOT IN ('cancelled', 'draft');

-- 3 ---------------------------------------------------------------------------
UPDATE meta.field_definition fd SET form_label = 'State of issue'
  FROM meta.entity_definition e
 WHERE fd.entity_id = e.id AND e.code = 'customer' AND fd.code = 'drivers_licence_state'
   AND fd.form_label = 'Licence state or territory';
UPDATE meta.field_definition fd SET form_label = 'Expiry date'
  FROM meta.entity_definition e
 WHERE fd.entity_id = e.id AND e.code = 'customer' AND fd.code = 'drivers_licence_expiry'
   AND fd.form_label = 'Licence expiry date';

-- 4 ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.abr_config (
  id          int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  is_active   boolean NOT NULL DEFAULT false,
  guid        text,                                  -- sealed (SECRET_SLOTS 'abr.guid')
  api_base    text NOT NULL DEFAULT 'https://abr.business.gov.au/json',
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid
);
INSERT INTO property.abr_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
