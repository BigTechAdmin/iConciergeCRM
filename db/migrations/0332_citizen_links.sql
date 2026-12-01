-- =============================================================================
-- 0332  THE COUNCIL'S OWN RESIDENT PORTAL, ACTING FOR A VERIFIED RATEPAYER
--
-- Requirements list v0.1, Release 1, M02: WP17.02 (rates assessment data,
-- balances and history for the council's portal), WP17.10 (statuses,
-- requests and payments in one citizen-facing view), WP17.14 (current and
-- past rates notices as PDFs).
--
-- The council's portal signs in as an integration client (0331) holding the
-- permission integration.citizen. It cannot read any ratepayer it likes. A
-- citizen proves to it, once, that they hold the rates notice, by the same
-- proof LGERP's own app uses: the assessment number and the amount on the
-- latest notice. LGERP checks the proof and returns a link. Every later
-- request names the link, and reaches that one assessment and nothing else.
-- Wrong proof is counted per client and assessment and locks after five
-- tries, so the endpoint cannot be used to guess assessment numbers.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.citizen_link (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id      uuid NOT NULL REFERENCES platform.integration_client(id) ON DELETE CASCADE,
  external_ref   text,
  assessment_id  uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  verified_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz,
  revoked_at     timestamptz,
  revoked_reason text
);
CREATE INDEX IF NOT EXISTS idx_citizen_link_client ON property.citizen_link (client_id) WHERE revoked_at IS NULL;
COMMENT ON TABLE property.citizen_link IS
  'A citizen of the council''s own portal who proved they hold a rates notice, linked to that one assessment for that one integration client.';

CREATE TABLE IF NOT EXISTS property.citizen_link_attempt (
  client_id      uuid NOT NULL REFERENCES platform.integration_client(id) ON DELETE CASCADE,
  assessment_key text NOT NULL,
  failed         integer NOT NULL DEFAULT 0,
  locked_until   timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, assessment_key)
);

DROP TRIGGER IF EXISTS trg_audit_citizen_link ON property.citizen_link;
CREATE TRIGGER trg_audit_citizen_link AFTER INSERT OR UPDATE OF revoked_at ON property.citizen_link
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
