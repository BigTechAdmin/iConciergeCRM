-- =============================================================================
-- 0102_permissible_income.sql
--
-- Special Schedule 1 — Permissible income for general rates. IPART caps a
-- council's TOTAL permissible general income each year (last year's permissible
-- income × (1 + rate peg / special variation) ± adjustments), and the council
-- must reconcile the general rates it actually levies to that cap. This table
-- holds the per-year inputs the schedule needs beyond the live levy figures.
-- Idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.permissible_income (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_year_id      uuid NOT NULL UNIQUE REFERENCES property.financial_year(id) ON DELETE CASCADE,
  notional_prior         numeric NOT NULL DEFAULT 0,     -- prior year's permissible/notional general income
  special_variation_pct  numeric NOT NULL DEFAULT 0,     -- approved SV % (in addition to / instead of the peg)
  expiring_variation     numeric NOT NULL DEFAULT 0,     -- income from an expiring SV to remove
  valuation_adjustment   numeric NOT NULL DEFAULT 0,     -- supplementary valuations / objections
  catch_up               numeric NOT NULL DEFAULT 0,     -- catch-up of previously unused permissible income
  notes                  text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
