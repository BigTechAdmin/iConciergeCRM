-- =============================================================================
-- 0374  RESERVES: TRANSFERS POSTED TO THE LEDGER, RESERVE TO RESERVE, INTEREST,
--       BUDGETED MOVEMENTS, LINKS, AND THE WA CASH-BACKED RESERVES STATEMENT
--
-- Requirements list v0.1, Release 2, M07 WP02.17 and WP02.18.
--
-- A transfer to or from a reserve now posts its appropriation (debit or credit
-- Accumulated Surplus against the reserve's account) and, for a cash-backed
-- reserve with its own bank or investment account, the cash moved between the
-- municipal bank and that account. A transfer between two reserves moves the
-- money directly, as a pair of movements with one journal. Interest earned on
-- a reserve's cash is allocated to it. Each reserve has budgeted transfers and
-- interest for each year, and links to the budget account, the long-term
-- financial plan, a project, an asset and a grant.
-- =============================================================================
ALTER TABLE property.reserve
  ADD COLUMN IF NOT EXISTS cash_backed boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS cash_account_code text,
  ADD COLUMN IF NOT EXISTS budget_account_code text,
  ADD COLUMN IF NOT EXISTS ltfp_reference text,
  ADD COLUMN IF NOT EXISTS job_id uuid REFERENCES property.job(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS asset_id uuid REFERENCES property.asset(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS grant_id uuid REFERENCES property.grant_award(id) ON DELETE SET NULL;

ALTER TABLE property.reserve_movement
  ADD COLUMN IF NOT EXISTS journal_id uuid,
  ADD COLUMN IF NOT EXISTS transfer_group uuid,
  ADD COLUMN IF NOT EXISTS counter_reserve_id uuid REFERENCES property.reserve(id);
ALTER TABLE property.reserve_movement DROP CONSTRAINT IF EXISTS reserve_movement_type_chk;
ALTER TABLE property.reserve_movement ADD CONSTRAINT reserve_movement_type_chk CHECK (movement_type IN ('transfer_to', 'transfer_from', 'interest'));

CREATE TABLE IF NOT EXISTS property.reserve_budget (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reserve_id        uuid NOT NULL REFERENCES property.reserve(id) ON DELETE CASCADE,
  financial_year_id uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  transfers_to      numeric(14,2) NOT NULL DEFAULT 0,
  transfers_from    numeric(14,2) NOT NULL DEFAULT 0,
  interest          numeric(14,2) NOT NULL DEFAULT 0,
  CONSTRAINT uq_reserve_budget UNIQUE (reserve_id, financial_year_id)
);

DROP TRIGGER IF EXISTS trg_audit_reserve_movement ON property.reserve_movement;
CREATE TRIGGER trg_audit_reserve_movement AFTER INSERT OR UPDATE OR DELETE ON property.reserve_movement FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_reserve_budget ON property.reserve_budget;
CREATE TRIGGER trg_audit_reserve_budget AFTER INSERT OR UPDATE OR DELETE ON property.reserve_budget FOR EACH ROW EXECUTE FUNCTION audit.log_change();
