-- =============================================================================
-- 0289_a_ratepayer_is_a_business_too.sql
--
-- A CUSTOMER COULD NOT HOLD AN ABN, AND A COUNCIL COULD NOT LOAD ONE.
--
-- property.ar_debtor has an abn. property.ap_creditor has an abn. The customer
-- register — which is where every RATEPAYER lives, including every company,
-- trust, incorporated association and body corporate that owns rateable land —
-- has no column for one at all.
--
-- That is not a cosmetic gap. A council issues a rate notice to a company and
-- an ABN belongs on it; a council taking a payment from a business and
-- withholding under the no-ABN rule needs the number to decide not to; and the
-- same legal entity appearing as a debtor (with an ABN) and as a ratepayer
-- (without one) cannot be reconciled across the two registers, which is exactly
-- the question a finance team asks at the end of a migration.
--
-- WHY IT SURFACED NOW. The "Set Up Your Council" customer template was found to
-- be missing most of what a council actually holds about a ratepayer. Seven of
-- those fields already existed on the table and were simply unreachable from
-- the wizard. This one did not exist at all, so no template could ever have
-- carried it.
--
-- NOT VALIDATED HERE, DELIBERATELY. An ABN has a check digit and this does not
-- compute it. A migration that refused a council's own historical data on a
-- checksum would stop a cutover over a number that is already wrong in their
-- old system and will stay wrong until somebody looks at it. The loader warns;
-- the column stores what the council has.
-- =============================================================================

ALTER TABLE property.customer
  ADD COLUMN IF NOT EXISTS abn text;

COMMENT ON COLUMN property.customer.abn IS
  'The Australian Business Number of an organisation customer, as the council holds it. '
  'Not checksum-validated on load: refusing a council''s own historical data over a check '
  'digit would stop a cutover for a number that is already wrong upstream. Matches the abn '
  'columns on property.ar_debtor and property.ap_creditor so the same legal entity can be '
  'reconciled across the three registers. Migration 0289.';

-- An ABN is how a business customer is found, by somebody holding an invoice.
CREATE INDEX IF NOT EXISTS idx_customer_abn
  ON property.customer (abn) WHERE abn IS NOT NULL;
