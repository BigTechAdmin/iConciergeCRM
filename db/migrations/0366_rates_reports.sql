-- =============================================================================
-- 0366  RATES REPORTS AS AT ANY DATE, IN EXCEL AND PDF, AND THE REVENUE BUDGET
--
-- Requirements list v0.1, Release 2, M06 WP01.14 (every rates report runnable
-- as at a prior date, with native Excel and PDF output), WP01.21 (arrears
-- instalment arrangements reconciled to the rates ledger) and WP01.26 (the
-- combined rates revenue report: received by rating type, with budget, prior
-- year actual, rate in the dollar, count, rate revenue and interim revenue).
--
-- The reports read the ledger as it stood on the date asked for; nothing is
-- stored for them except the revenue budget, which is the council's own figure
-- for each rating category in each year.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.rate_revenue_budget (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_year_id  uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  rating_category_id uuid NOT NULL REFERENCES property.rating_category(id) ON DELETE CASCADE,
  budget_amount      numeric(14,2) NOT NULL DEFAULT 0,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_rate_revenue_budget UNIQUE (financial_year_id, rating_category_id)
);
DROP TRIGGER IF EXISTS trg_audit_rate_revenue_budget ON property.rate_revenue_budget;
CREATE TRIGGER trg_audit_rate_revenue_budget AFTER INSERT OR UPDATE OR DELETE ON property.rate_revenue_budget FOR EACH ROW EXECUTE FUNCTION audit.log_change();
