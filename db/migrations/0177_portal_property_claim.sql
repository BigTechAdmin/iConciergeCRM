-- =============================================================================
-- 0177_portal_property_claim.sql — resident "Add a property" requests.
--
-- SECURITY-BY-DESIGN. A resident must NEVER be able to link themselves to an
-- arbitrary property (that would expose another owner's rates, balances and
-- service requests). So the resident app's "Add a property" does NOT create a
-- property_role link — it lodges a CLAIM that council staff verify (against the
-- rate record / ownership evidence) before any link is granted. Until a staff
-- member approves it, the resident sees only "pending verification" and gains no
-- access to the property's data. Per-council, audited, idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.portal_property_claim (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES property.portal_account(id) ON DELETE CASCADE,
  customer_id   uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  address_text  text NOT NULL,                 -- the address the resident is claiming
  assessment_ref text,                         -- optional rate/assessment number they quoted
  relationship  text,                          -- owner | ratepayer | agent | tenant | other
  note          text,                          -- anything else they told us
  status        text NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
  property_id   uuid REFERENCES property.property(id) ON DELETE SET NULL,  -- set by staff on approval
  reviewed_by   uuid,
  reviewed_at   timestamptz,
  review_note   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT portal_property_claim_status_chk CHECK (status IN ('pending','approved','rejected')),
  CONSTRAINT portal_property_claim_rel_chk CHECK (relationship IS NULL OR relationship IN ('owner','ratepayer','agent','tenant','other'))
);
CREATE INDEX IF NOT EXISTS idx_portal_claim_customer ON property.portal_property_claim (customer_id);
CREATE INDEX IF NOT EXISTS idx_portal_claim_status   ON property.portal_property_claim (status);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_portal_claim_ts') THEN
    CREATE TRIGGER trg_portal_claim_ts    BEFORE INSERT OR UPDATE ON property.portal_property_claim FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_audit_portal_claim') THEN
    CREATE TRIGGER trg_audit_portal_claim AFTER INSERT OR UPDATE OR DELETE ON property.portal_property_claim FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
END $$;
