-- =============================================================================
-- 0065 — PAYG withholding coefficients (ATO Schedule 1 — Statement of formulas
--        for calculating amounts to be withheld, NAT 1004).
-- Weekly coefficients as published by the ATO on 17 June 2026, effective for the
-- 2026–27 financial year (from 1 July 2026). Formula: y = a*x - b, where x is
-- weekly-equivalent earnings (whole dollars + 0.99) and y is rounded to the
-- nearest dollar. The top bracket ("& over") uses a large sentinel upper bound.
-- Source: ATO Schedule 1, "Coefficients to use in formulas for withholding from
-- weekly payments". Idempotent (keyed on effective_from, scale, bracket).
-- =============================================================================

INSERT INTO property.payg_coefficient (effective_from, scale, bracket, earnings_lt, coeff_a, coeff_b) VALUES
  -- Scale 1 — no tax-free threshold claimed
  (DATE '2026-07-01', 1, 1,      188.00, 0.1500,   0.1500),
  (DATE '2026-07-01', 1, 2,      371.00, 0.2084,  11.0185),
  (DATE '2026-07-01', 1, 3,      515.00, 0.1790,   0.1066),
  (DATE '2026-07-01', 1, 4,      932.00, 0.3227,  74.1674),
  (DATE '2026-07-01', 1, 5,     2246.00, 0.3200,  71.6508),
  (DATE '2026-07-01', 1, 6,     3303.00, 0.3900, 228.8816),
  (DATE '2026-07-01', 1, 7, 99999999.00, 0.4700, 493.1893),

  -- Scale 2 — tax-free threshold claimed (the default for most residents)
  (DATE '2026-07-01', 2, 1,      362.00, 0.0000,   0.0000),
  (DATE '2026-07-01', 2, 2,      538.00, 0.1500,  54.3462),
  (DATE '2026-07-01', 2, 3,      673.00, 0.2500, 108.2135),
  (DATE '2026-07-01', 2, 4,      721.00, 0.1700,  54.3473),
  (DATE '2026-07-01', 2, 5,      865.00, 0.1790,  60.8377),
  (DATE '2026-07-01', 2, 6,     1282.00, 0.3227, 185.1935),
  (DATE '2026-07-01', 2, 7,     2596.00, 0.3200, 181.7319),
  (DATE '2026-07-01', 2, 8,     3653.00, 0.3900, 363.4627),
  (DATE '2026-07-01', 2, 9, 99999999.00, 0.4700, 655.7704),

  -- Scale 3 — foreign residents
  (DATE '2026-07-01', 3, 1,     2596.00, 0.3000,   0.3000),
  (DATE '2026-07-01', 3, 2,     3653.00, 0.3700, 181.7308),
  (DATE '2026-07-01', 3, 3, 99999999.00, 0.4500, 474.0385),

  -- Scale 5 — full Medicare levy exemption
  (DATE '2026-07-01', 5, 1,      362.00, 0.0000,   0.0000),
  (DATE '2026-07-01', 5, 2,      721.00, 0.1500,  54.3462),
  (DATE '2026-07-01', 5, 3,      865.00, 0.1590,  60.8365),
  (DATE '2026-07-01', 5, 4,     1282.00, 0.3027, 185.1923),
  (DATE '2026-07-01', 5, 5,     2596.00, 0.3000, 181.7308),
  (DATE '2026-07-01', 5, 6,     3653.00, 0.3700, 363.4615),
  (DATE '2026-07-01', 5, 7, 99999999.00, 0.4500, 655.7692),

  -- Scale 6 — half Medicare levy exemption
  (DATE '2026-07-01', 6, 1,      362.00, 0.0000,   0.0000),
  (DATE '2026-07-01', 6, 2,      721.00, 0.1500,  54.3462),
  (DATE '2026-07-01', 6, 3,      865.00, 0.1590,  60.8365),
  (DATE '2026-07-01', 6, 4,      908.00, 0.3027, 185.1923),
  (DATE '2026-07-01', 6, 5,     1135.00, 0.3527, 230.6135),
  (DATE '2026-07-01', 6, 6,     1282.00, 0.3127, 185.1923),
  (DATE '2026-07-01', 6, 7,     2596.00, 0.3100, 181.7308),
  (DATE '2026-07-01', 6, 8,     3653.00, 0.3800, 363.4615),
  (DATE '2026-07-01', 6, 9, 99999999.00, 0.4600, 655.7692)
ON CONFLICT (effective_from, scale, bracket) DO NOTHING;
