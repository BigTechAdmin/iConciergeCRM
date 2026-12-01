-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0020_rates_arrears_demo.sql — a single demonstration "long-term defaulter" so
-- the Section 721 recovery screen has realistic data to show.
--
-- Creates unpaid arrears for the THREE OLDEST financial years on file, on the
-- earliest residential assessment. 0013 seeds seven years ending with the one
-- covering today, so the oldest of these is always ~6 years overdue and the
-- assessment correctly appears in the sale-of-land recovery list — which is the
-- whole point of the row, and which stopped being true the moment the year
-- codes were written here as literals. This is demo data only — delete these
-- arrears rows (or pay them off) to clear it.
-- Idempotent.
-- =============================================================================

WITH oldest AS (
  SELECT fy.id, fy.code, fy.end_date,
         row_number() OVER (ORDER BY fy.start_date) AS n
    FROM property.financial_year fy
   ORDER BY fy.start_date LIMIT 3
)
INSERT INTO property.assessment_arrears (assessment_id, origin_financial_year_id, origin_year_code, due_date, amount)
SELECT t.id, fy.id, fy.code, fy.end_date, (780 + fy.n * 40)::numeric
  FROM (SELECT ra.id FROM property.rate_assessment ra
          JOIN property.rating_category c ON c.id=ra.rating_category_id
         WHERE c.code='RESIDENTIAL' AND ra.status='active'
         ORDER BY ra.assessment_number LIMIT 1) t
  CROSS JOIN oldest fy
ON CONFLICT (assessment_id, origin_financial_year_id) DO NOTHING;

-- Recompute the demo assessment's balance to include the carried-forward arrears.
UPDATE property.rate_assessment ra SET balance =
   COALESCE((SELECT sum(ac.amount - ac.rebate_amount) FROM property.assessment_charge ac
               JOIN property.financial_year f ON f.id=ac.financial_year_id AND f.is_current WHERE ac.assessment_id=ra.id),0)
 + COALESCE((SELECT sum(aa.amount) FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id),0)
 + COALESCE((SELECT sum(t.amount) FROM property.assessment_transaction t WHERE t.assessment_id=ra.id),0)
 WHERE ra.id IN (SELECT aa.assessment_id FROM property.assessment_arrears aa);
-- @demo-end
