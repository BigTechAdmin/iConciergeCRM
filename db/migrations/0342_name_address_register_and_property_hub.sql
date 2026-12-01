-- =============================================================================
-- 0342  THE NAME AND ADDRESS REGISTER, AND THE PROPERTY AS THE HUB
--
-- Requirements list v0.1, Release 1, M04:
--   WP14.01, WP14.05  creditors and employees linked to the one name and address
--                     register (property.customer), as debtors, owners,
--                     applicants and animal owners already are;
--   WP14.04           the land registry's address for each parcel, compared with
--                     the property's street address, and every difference flagged;
--   WP14.07           a rating review raised when a planning, building,
--                     subdivision or pool decision may change a property's
--                     valuation or rating category.
-- =============================================================================

-- ---- 1. Creditors and employees on the register ----------------------------
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL;
ALTER TABLE property.employee    ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_ap_creditor_customer ON property.ap_creditor (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_employee_customer    ON property.employee (customer_id) WHERE customer_id IS NOT NULL;

/* Linked now only where there is no doubt: a creditor whose ABN is held by
   exactly one active organisation on the register, and an employee whose email
   is held by exactly one active person. Everything else is linked by an
   officer, from the record, with the register's own matches offered. */
UPDATE property.ap_creditor cr SET customer_id = m.id
  FROM (SELECT regexp_replace(abn, '\D', '', 'g') AS abn, min(id::text)::uuid AS id
          FROM property.customer
         WHERE is_active AND kind = 'organisation' AND abn IS NOT NULL AND merged_into_id IS NULL
         GROUP BY 1 HAVING count(*) = 1) m
 WHERE cr.customer_id IS NULL AND cr.abn IS NOT NULL AND regexp_replace(cr.abn, '\D', '', 'g') = m.abn AND m.abn <> '';
UPDATE property.employee e SET customer_id = m.id
  FROM (SELECT lower(email) AS email, min(id::text)::uuid AS id
          FROM property.customer
         WHERE is_active AND kind = 'person' AND email IS NOT NULL AND merged_into_id IS NULL
         GROUP BY 1 HAVING count(*) = 1) m
 WHERE e.customer_id IS NULL AND e.email IS NOT NULL AND lower(e.email) = m.email;

-- ---- 2. The land registry's address, and the comparison --------------------
ALTER TABLE property.parcel ADD COLUMN IF NOT EXISTS registry_address text;
ALTER TABLE property.parcel ADD COLUMN IF NOT EXISTS registry_address_source text;

CREATE TABLE IF NOT EXISTS property.address_alignment (
  property_id      uuid PRIMARY KEY REFERENCES property.property(id) ON DELETE CASCADE,
  state            text NOT NULL,
  street_address   text,
  registry_address text,
  differences      text[] NOT NULL DEFAULT '{}',
  checked_at       timestamptz NOT NULL DEFAULT now(),
  accepted_by      uuid,
  accepted_at      timestamptz,
  accepted_reason  text,
  accepted_for     text,
  CONSTRAINT address_alignment_state_chk CHECK (state IN ('matched', 'mismatch', 'accepted', 'no_registry_address', 'no_street_address'))
);
CREATE INDEX IF NOT EXISTS idx_address_alignment_mismatch ON property.address_alignment (checked_at) WHERE state = 'mismatch';

-- ---- 3. Rating reviews -------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.rating_review (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id    uuid REFERENCES property.property(id) ON DELETE SET NULL,
  assessment_id  uuid REFERENCES property.rate_assessment(id) ON DELETE SET NULL,
  source         text NOT NULL,
  source_id      uuid,
  source_ref     text,
  reason         text NOT NULL,
  raised_at      timestamptz NOT NULL DEFAULT now(),
  status         text NOT NULL DEFAULT 'open',
  outcome        text,
  resolved_at    timestamptz,
  resolved_by    uuid,
  CONSTRAINT rating_review_source_chk CHECK (source IN ('planning', 'building', 'subdivision', 'pool', 'manual')),
  CONSTRAINT rating_review_status_chk CHECK (status IN ('open', 'changed', 'no_change')),
  CONSTRAINT rating_review_resolve_chk CHECK (status = 'open' OR (outcome IS NOT NULL AND resolved_at IS NOT NULL))
);
/* One open review per thing that raised it: a determination saved twice does not
   ask the rating team twice. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_rating_review_open_source ON property.rating_review (source, source_id) WHERE status = 'open' AND source_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_rating_review_open ON property.rating_review (raised_at) WHERE status = 'open';

DROP TRIGGER IF EXISTS trg_audit_address_alignment ON property.address_alignment;
CREATE TRIGGER trg_audit_address_alignment AFTER INSERT OR UPDATE OR DELETE ON property.address_alignment
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('property_id', '');
DROP TRIGGER IF EXISTS trg_audit_rating_review ON property.rating_review;
CREATE TRIGGER trg_audit_rating_review AFTER INSERT OR UPDATE OR DELETE ON property.rating_review
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---- 4. What raises a rating review -----------------------------------------
/* The rating team decides what a determination does to a valuation; LGERP only
   makes sure they are asked. An approval raises a review when it creates lots
   or dwellings, is a subdivision or occupation certificate, or is for work
   estimated at or above the council's threshold. A pool raises one when it
   comes off the register as filled in, removed or demolished. Raised by trigger, so every
   way in (the screen, the planning portal, an import) asks the same question. */
ALTER TABLE property.rates_settings ADD COLUMN IF NOT EXISTS review_cost_threshold numeric NOT NULL DEFAULT 100000;
ALTER TABLE property.rates_settings ADD COLUMN IF NOT EXISTS review_on_planning boolean NOT NULL DEFAULT true;
ALTER TABLE property.rates_settings ADD COLUMN IF NOT EXISTS review_on_pools boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION property.raise_rating_review(p_property uuid, p_source text, p_source_id uuid, p_ref text, p_reason text)
RETURNS uuid LANGUAGE plpgsql AS $fn$
DECLARE v_id uuid; v_assess uuid;
BEGIN
  SELECT id INTO v_assess FROM property.rate_assessment WHERE property_id = p_property AND is_active ORDER BY created_at LIMIT 1;
  INSERT INTO property.rating_review (property_id, assessment_id, source, source_id, source_ref, reason)
  VALUES (p_property, v_assess, p_source, p_source_id, p_ref, p_reason)
  ON CONFLICT (source, source_id) WHERE status = 'open' AND source_id IS NOT NULL DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END $fn$;

CREATE OR REPLACE FUNCTION property.trg_da_rating_review() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE s record; v_code text; v_cat text; v_source text; v_why text[] := '{}'; v_prop uuid;
BEGIN
  IF NEW.determination IS DISTINCT FROM 'approved' OR (TG_OP = 'UPDATE' AND OLD.determination IS NOT DISTINCT FROM 'approved') THEN RETURN NEW; END IF;
  SELECT * INTO s FROM property.rates_settings WHERE id = 1;
  IF s.id IS NOT NULL AND NOT s.review_on_planning THEN RETURN NEW; END IF;
  SELECT t.code, t.category INTO v_code, v_cat FROM property.da_application_type t WHERE t.id = NEW.type_id;
  v_prop := COALESCE(NEW.property_id, (SELECT property_id FROM property.da_application_property WHERE application_id = NEW.id LIMIT 1));
  IF v_prop IS NULL THEN RETURN NEW; END IF;
  v_cat := COALESCE(v_cat, NEW.category);
  v_source := CASE WHEN v_cat = 'subdivision' THEN 'subdivision'
                   WHEN v_cat IN ('construction', 'occupation', 'complying') THEN 'building' ELSE 'planning' END;
  IF v_cat = 'subdivision' THEN v_why := v_why || 'a subdivision was certified'::text; END IF;
  IF v_cat = 'occupation' THEN v_why := v_why || 'the building may now be occupied'::text; END IF;
  IF COALESCE(NEW.number_of_lots, 0) > 1 THEN v_why := v_why || (NEW.number_of_lots || ' lots'); END IF;
  IF COALESCE(NEW.number_of_dwellings, 0) > 0 THEN v_why := v_why || (NEW.number_of_dwellings || CASE WHEN NEW.number_of_dwellings = 1 THEN ' dwelling' ELSE ' dwellings' END); END IF;
  IF COALESCE(NEW.estimated_cost, 0) >= COALESCE(s.review_cost_threshold, 100000) THEN
    v_why := v_why || ('estimated cost $' || to_char(NEW.estimated_cost, 'FM999,999,999,990'));
  END IF;
  IF array_length(v_why, 1) IS NULL THEN RETURN NEW; END IF;
  PERFORM property.raise_rating_review(v_prop, v_source, NEW.id, NEW.application_number,
    'Approved ' || COALESCE(v_code, 'application') || ' ' || NEW.application_number || ': ' || array_to_string(v_why, ', ')
    || '. Check whether the valuation or rating category should change.');
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_da_rating_review ON property.da_application;
CREATE TRIGGER trg_da_rating_review AFTER INSERT OR UPDATE OF determination ON property.da_application
  FOR EACH ROW EXECUTE FUNCTION property.trg_da_rating_review();

CREATE OR REPLACE FUNCTION property.trg_pool_rating_review() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE s record;
BEGIN
  IF NEW.property_id IS NULL OR NEW.status NOT IN ('filled_in', 'removed', 'demolished') OR OLD.status IS NOT DISTINCT FROM NEW.status THEN RETURN NEW; END IF;
  SELECT * INTO s FROM property.rates_settings WHERE id = 1;
  IF s.id IS NOT NULL AND NOT s.review_on_pools THEN RETURN NEW; END IF;
  PERFORM property.raise_rating_review(NEW.property_id, 'pool', NEW.id, NEW.pool_number,
    'Pool ' || NEW.pool_number || ' was ' || replace(NEW.status, '_', ' ')
    || '. Check whether the valuation should change.');
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_pool_rating_review ON property.pool;
CREATE TRIGGER trg_pool_rating_review AFTER UPDATE OF status ON property.pool
  FOR EACH ROW EXECUTE FUNCTION property.trg_pool_rating_review();
