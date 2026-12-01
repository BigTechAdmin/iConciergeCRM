-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0070 — Driving Range demo data (Hudson Park).
-- 24 bays, the indicative fee-schedule products, trading hours + peak bands,
-- default config, two demo customers (one with a prepaid ball balance from a
-- value card), and a few bookings for TODAY so the bay board has life.
-- Idempotent (guarded).
-- =============================================================================

-- ---- Bays (1–24): a realistic mix of attributes -----------------------------
INSERT INTO property.range_bay (bay_number, position_label, covered, floodlit, accessible, coaching_bay, left_handed, target_orientation, status, dispenser_id, sort_order)
SELECT n,
       'Bay ' || n,
       (n <= 16),                       -- lower bays covered
       true,                            -- whole range floodlit
       (n IN (1,2)),                    -- accessible bays
       (n IN (23,24)),                  -- coaching bays
       (n IN (8,16)),                   -- left-handed friendly
       'North',
       CASE WHEN n = 20 THEN 'maintenance' ELSE 'in_service' END,
       'DSP-' || lpad(n::text, 2, '0'),
       n * 10
FROM generate_series(1, 24) n
WHERE NOT EXISTS (SELECT 1 FROM property.range_bay);

-- ---- Products (indicative fee schedule) -------------------------------------
INSERT INTO property.range_product (code, name, product_type, balls, price, gst_treatment, description, sort_order) VALUES
  ('small_bucket', 'Small bucket',        'bucket',     60,   23.00, 'gst_free', '60 range balls',              10),
  ('large_bucket', 'Large bucket',        'bucket',    120,   34.50, 'gst_free', '120 range balls',             20),
  ('vc_10_small',  'Value card — 10 small','value_card',600,  207.00, 'gst_free', '600 balls of credit',         30),
  ('vc_10_large',  'Value card — 10 large','value_card',1200, 310.50, 'gst_free', '1,200 balls of credit',       40),
  ('vc_20_large',  'Value card — 20 large','value_card',2400, 586.50, 'gst_free', '2,400 balls of credit',       50),
  ('kids_club',    'Kids Club session',   'kids_club',  60,    5.00, 'gst_free', 'Junior session, age eligibility applies', 60),
  ('hire_iron',    'Club hire — iron',    'hire',        0,    7.00, 'gst_free', 'Per item per session',        70),
  ('hire_driver',  'Club hire — driver',  'hire',        0,   10.00, 'gst_free', 'Per item per session',        80)
ON CONFLICT (code) DO NOTHING;

-- ---- Trading hours + peak bands (minutes from midnight; close can exceed 1440)
INSERT INTO property.range_hours (weekday, closed, open_min, close_min, peak_start_min, peak_end_min, maint_start_min, maint_end_min) VALUES
  (1, false, 390, 1500, 960, 1230, NULL, NULL),   -- Mon 6:30–1:00, peak 16:00–20:30
  (2, false, 390, 1500, 960, 1230, NULL, NULL),   -- Tue
  (3, false, 390, 1500, 960, 1230, NULL, NULL),   -- Wed
  (4, false, 540, 1500, 960, 1230, 390, 540),     -- Thu 9:00–1:00 (maint 6:30–9:00)
  (5, false, 390, 1500, 930, 1230, NULL, NULL),   -- Fri 6:30–1:00, peak 15:30–20:30
  (6, false, 390, 1500, 420, 720,  NULL, NULL),   -- Sat 6:30–1:00, peak 7:00–12:00
  (0, false, 390, 1500, 420, 720,  NULL, NULL)    -- Sun
ON CONFLICT (weekday) DO NOTHING;

-- ---- Default config ---------------------------------------------------------
INSERT INTO property.range_config (id) VALUES ('default') ON CONFLICT (id) DO NOTHING;

-- ---- Two demo customers -----------------------------------------------------
INSERT INTO property.customer (customer_number, full_name, kind, email, phone)
SELECT 'RNG0001', 'Daniel Okafor', 'person', 'daniel.okafor@example.com', '0400 111 222'
WHERE NOT EXISTS (SELECT 1 FROM property.customer WHERE email='daniel.okafor@example.com');
INSERT INTO property.customer (customer_number, full_name, kind, email, phone)
SELECT 'RNG0002', 'Priya Nair', 'person', 'priya.nair.range@example.com', '0400 333 444'
WHERE NOT EXISTS (SELECT 1 FROM property.customer WHERE email='priya.nair.range@example.com');

-- ---- Daniel has a prepaid ball balance (bought a 10-large value card) --------
DO $$
DECLARE dan uuid; bexists int;
BEGIN
  SELECT id INTO dan FROM property.customer WHERE email='daniel.okafor@example.com';
  SELECT count(*) INTO bexists FROM property.range_ball_balance WHERE customer_id=dan;
  IF bexists = 0 THEN
    INSERT INTO property.range_ball_balance (customer_id, balance, expires_on) VALUES (dan, 1200, (CURRENT_DATE + INTERVAL '24 months')::date);
    INSERT INTO property.range_ball_movement (customer_id, quantity, reason, detail, channel, balance_after)
      VALUES (dan, 1200, 'value_card', 'Value card — 10 large', 'counter', 1200);
  END IF;
END $$;

-- ---- A few bookings for TODAY so the bay board is alive ----------------------
INSERT INTO property.range_booking (reference, customer_id, bay_id, booking_date, start_min, end_min, duration_min, band, balls, from_balance, product_id, price, gst_amount, status, channel, token)
SELECT v.ref, c.id, b.id, CURRENT_DATE, v.s, v.e, v.d, v.band, v.balls, v.frombal,
       p.id, v.price, 0, v.status, 'counter', 'TKN' || v.ref
FROM (VALUES
  ('HP000001','daniel.okafor@example.com', 5, 600, 660, 60, 'off_peak', 120, true,  'large_bucket', 0.00,  'checked_in'),
  ('HP000002','priya.nair.range@example.com', 9, 990, 1050, 60, 'peak', 60, false, 'small_bucket', 23.00, 'booked'),
  ('HP000003','daniel.okafor@example.com', 12, 480, 540, 60, 'off_peak', 60, false, 'small_bucket', 23.00, 'no_show')
) AS v(ref, email, bayno, s, e, d, band, balls, frombal, prodcode, price, status)
JOIN property.customer c ON c.email = v.email
JOIN property.range_bay b ON b.bay_number = v.bayno
JOIN property.range_product p ON p.code = v.prodcode
WHERE NOT EXISTS (SELECT 1 FROM property.range_booking WHERE reference = v.ref);

-- Daniel's checked-in session dispensed 120 balls from his prepaid balance.
DO $$
DECLARE dan uuid; bk uuid; already int;
BEGIN
  SELECT id INTO dan FROM property.customer WHERE email='daniel.okafor@example.com';
  SELECT id INTO bk FROM property.range_booking WHERE reference='HP000001';
  SELECT count(*) INTO already FROM property.range_ball_movement WHERE booking_id=bk;
  IF dan IS NOT NULL AND bk IS NOT NULL AND already = 0 THEN
    UPDATE property.range_ball_balance SET balance = 1080 WHERE customer_id=dan AND balance=1200;
    INSERT INTO property.range_ball_movement (customer_id, quantity, reason, detail, channel, booking_id, balance_after)
      VALUES (dan, -120, 'dispense', 'Session HP000001', 'bay', bk, 1080);
  END IF;
END $$;
-- @demo-end
