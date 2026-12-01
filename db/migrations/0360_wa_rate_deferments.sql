-- =============================================================================
-- 0360  WA PENSIONER DEFERMENTS: AN INTEREST-FREE DEFERRED BALANCE
--
-- Requirements list v0.1, Release 2, M06 WP01.08 (deferred pensioner rates
-- held with no interest), WP01.18 (deferred pensioners reconciliation),
-- WP01.22 (deferred rate balances reconciliation), WP01.23 (deferred rates
-- report) and WP01.28 (compliance with the Rates and Charges (Rebates and
-- Deferments) Act 1992).
--
-- An eligible pensioner may defer the rates they owe (after their rebate).
-- Deferring moves the amount off the rates account, so it attracts no penalty
-- interest and no recovery action, and onto a separate deferred balance kept
-- against the land, which the State refunds to the council through the claim.
-- When the land is sold or the entitlement ends, the deferred amount is
-- brought back onto the rates account to be paid.
--
-- The deferred balance is a ledger of its own: every deferral, reinstatement
-- and write-off a dated line, so the balance at any date and its movement over
-- a year are sums, never a figure somebody typed.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.rate_deferment (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id     uuid NOT NULL REFERENCES property.rate_assessment(id),
  financial_year_id uuid REFERENCES property.financial_year(id),
  kind              text NOT NULL,
  amount            numeric NOT NULL,
  effective_date    date NOT NULL DEFAULT current_date,
  reason            text,
  transaction_id    uuid REFERENCES property.assessment_transaction(id) ON DELETE SET NULL,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_deferment_kind_chk CHECK (kind IN ('deferred', 'reinstated', 'written_off')),
  CONSTRAINT rate_deferment_sign_chk CHECK ((kind = 'deferred' AND amount > 0) OR (kind <> 'deferred' AND amount < 0))
);
CREATE INDEX IF NOT EXISTS idx_rate_deferment_asmt ON property.rate_deferment (assessment_id, effective_date);

ALTER TABLE property.wa_rebate_claim_line
  ADD COLUMN IF NOT EXISTS deferred_amount numeric NOT NULL DEFAULT 0;
ALTER TABLE property.wa_rebate_claim
  ADD COLUMN IF NOT EXISTS deferred_total numeric NOT NULL DEFAULT 0;

DROP TRIGGER IF EXISTS trg_audit_rate_deferment ON property.rate_deferment;
CREATE TRIGGER trg_audit_rate_deferment AFTER INSERT OR UPDATE OR DELETE ON property.rate_deferment FOR EACH ROW EXECUTE FUNCTION audit.log_change();
