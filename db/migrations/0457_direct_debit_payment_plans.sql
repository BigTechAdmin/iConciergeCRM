-- 0457_direct_debit_payment_plans.sql
-- Idempotent. Adds a column and widens one CHECK; no row is changed or removed.
--
-- =============================================================================
-- THREE WAYS TO PAY RATES BY DIRECT DEBIT (crm-2026-11-05d)
--
-- The resident app's direct debit form only knew rates smoothing: a fixed
-- amount taken on a fixed frequency. Gloria asked for the other two ways a
-- ratepayer actually pays, so a direct debit now carries its plan:
--
--   fixed        Rates smoothing. The amount the resident chose, every month.
--                This is what every existing direct debit already is.
--   instalments  The quarterly instalments on the rates notice, each taken on
--                its due date for whatever is then due.
--   annual       The whole year in one payment, taken on the first due date.
--
-- An instalment or annual plan does not end when the year's balance reaches
-- nil: it waits for next year's notice, which is what "pay my rates by direct
-- debit" means to the person who set it up.
--
-- 'annual' joins the frequencies so an annual plan can say so rather than
-- passing itself off as quarterly. Widening the list rejects nothing that was
-- accepted before.
-- =============================================================================

ALTER TABLE property.payment_arrangement
  ADD COLUMN IF NOT EXISTS payment_plan text NOT NULL DEFAULT 'fixed';
ALTER TABLE property.payment_arrangement DROP CONSTRAINT IF EXISTS arrangement_payment_plan_chk;
ALTER TABLE property.payment_arrangement
  ADD CONSTRAINT arrangement_payment_plan_chk CHECK (payment_plan IN ('fixed','instalments','annual'));

ALTER TABLE property.payment_arrangement DROP CONSTRAINT IF EXISTS arrangement_freq_chk;
ALTER TABLE property.payment_arrangement
  ADD CONSTRAINT arrangement_freq_chk CHECK (frequency IN ('weekly','fortnightly','monthly','quarterly','annual'));

COMMENT ON COLUMN property.payment_arrangement.payment_plan IS
  'fixed = rates smoothing (amount every period); instalments = each notice instalment on its due date; annual = the full year on the first due date.';
