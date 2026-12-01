-- =============================================================================
-- 0017_rates_interest.sql — default interest settings + the current year's rate.
-- NSW maximum overdue interest rate for 2025/26 is set here as a starting point
-- (councils adjust it to the Minister's determination each year). Idempotent.
-- =============================================================================

INSERT INTO property.rates_settings (id, interest_method, interest_min_balance, interest_grace_days, default_interest_rate)
VALUES (1, 'daily', 1, 0, 10.5)
ON CONFLICT (id) DO NOTHING;

-- Give the current rating year an overdue interest rate if it has none.
UPDATE property.financial_year
   SET interest_rate_percent = 10.5
 WHERE is_current AND interest_rate_percent IS NULL;
