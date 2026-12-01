-- =============================================================================
-- 0042_fee_scale.sql  —  the NSW development-application fee scale.
--
-- The regulated fee scale on the estimated cost of works (EP&A Regulation): a
-- base fee per band plus a marginal rate per $1,000 (or part) over the band
-- floor. Seeded once so DA lodgement fees calculate out of the box. Idempotent.
-- =============================================================================

DO $$
DECLARE sc uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM property.da_fee_scale WHERE code='DA-STD') THEN RETURN; END IF;
  INSERT INTO property.da_fee_scale (code, name, category, description)
    VALUES ('DA-STD', 'Development Application — statutory scale', 'development',
            'Fee on the estimated cost of development (EP&A Regulation scale).')
    RETURNING id INTO sc;
  INSERT INTO property.da_fee_scale_band (scale_id, min_cost, max_cost, base_fee, rate_per_1000, sort_order) VALUES
    (sc,        0,       5000,      110,   0,    10),
    (sc,     5000,      50000,      170,   3.00, 20),
    (sc,    50000,     250000,      352,   3.64, 30),
    (sc,   250000,     500000,     1160,   2.34, 40),
    (sc,   500000,    1000000,     1745,   1.64, 50),
    (sc,  1000000,   10000000,     2615,   1.44, 60),
    (sc, 10000000,       NULL,    15875,   1.19, 70);
END $$;
