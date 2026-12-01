-- =============================================================================
-- 0049_contribution_index.sql
--
-- A representative quarterly index series (Consumer Price Index, All Groups) so
-- developer contributions index between consent and payment, as the plans
-- require. Values are illustrative. Idempotent.
--
-- TWELVE QUARTERS, ENDING WITH THE ONE TODAY FALLS IN — generated, not typed.
-- The series used to be twelve literals stopping at March 2026: correct on the
-- day it was written, and more than a year out of date on any install opened
-- later. Indexing a contribution between consent and payment is the whole point
-- of this table and it can only reach as far as the last quarter it holds, so a
-- system installed in 2028 would index a 2028 payment at a 2026 figure and
-- quietly under-collect. Same fix and the same reason as the financial years in
-- db/seed/0013: a demo dates itself off the day it RUNS, never off the day it
-- was written.
--
-- A quarter is labelled by the quarter it MEASURES, which ends the month before
-- the period begins (period 1 April → "Mar"), and the values ramp at ~0.88% a
-- quarter — 100.00 three years ago to ~110 now, which is what the typed series
-- did.
-- =============================================================================

WITH quarters AS (
  SELECT g AS back,
         (date_trunc('quarter', current_date) - ((g * 3) || ' months')::interval)::date AS d
    FROM generate_series(0, 11) AS g
)
INSERT INTO property.contribution_index (period_date, label, index_value)
SELECT q.d,
       to_char(q.d - interval '1 month', 'Mon YYYY'),
       round((100.00 * power(1.0088, 11 - q.back))::numeric, 2)
  FROM quarters q
 WHERE NOT EXISTS (SELECT 1 FROM property.contribution_index ci WHERE ci.period_date = q.d);
