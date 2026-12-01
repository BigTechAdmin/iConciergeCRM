-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0071 — Driving Range phase-2 demo data (Hudson Park).
--   Coaches + availability, a Kids Club program with sessions, a couple of
--   household members (juniors), gift vouchers, a promotion, notification
--   templates, a few devices, and sample lessons + enrolments — so every
--   phase-2 screen opens with life in it.
-- Idempotent (guarded / ON CONFLICT).
-- =============================================================================

-- ---- Coaches ----------------------------------------------------------------
INSERT INTO property.range_coach (full_name, email, phone, bio, permit_number, permit_expiry, credentials, fee_arrangement, status)
SELECT 'Marcus Webb', 'marcus.webb@example.com', '0400 555 100',
       'PGA-qualified head coach; junior development specialist.', 'PGA-4471',
       (CURRENT_DATE + INTERVAL '10 months')::date, 'PGA Australia — Vocational', 'Council retains 20% of lesson fee', 'active'
WHERE NOT EXISTS (SELECT 1 FROM property.range_coach WHERE email='marcus.webb@example.com');
INSERT INTO property.range_coach (full_name, email, phone, bio, permit_number, permit_expiry, credentials, fee_arrangement, status)
SELECT 'Sophie Tran', 'sophie.tran@example.com', '0400 555 200',
       'Short-game and putting coach; adult clinics.', 'PGA-5582',
       (CURRENT_DATE + INTERVAL '4 months')::date, 'PGA Australia — Membership', 'Council retains 20% of lesson fee', 'active'
WHERE NOT EXISTS (SELECT 1 FROM property.range_coach WHERE email='sophie.tran@example.com');

-- ---- Coach availability (weekly recurring windows) --------------------------
-- Marcus: Tue/Thu/Sat mornings on coaching bay 23; Sophie: Wed/Fri afternoons on bay 24.
INSERT INTO property.range_coach_availability (coach_id, weekday, start_min, end_min, bay_id)
SELECT co.id, v.wd, v.s, v.e, ba.id
FROM (VALUES
  ('marcus.webb@example.com', 2, 540, 720,  23),
  ('marcus.webb@example.com', 4, 540, 720,  23),
  ('marcus.webb@example.com', 6, 480, 720,  23),
  ('sophie.tran@example.com', 3, 780, 1020, 24),
  ('sophie.tran@example.com', 5, 780, 1020, 24)
) AS v(email, wd, s, e, bayno)
JOIN property.range_coach co ON co.email = v.email
JOIN property.range_bay ba ON ba.bay_number = v.bayno
WHERE NOT EXISTS (
  SELECT 1 FROM property.range_coach_availability a
  WHERE a.coach_id = co.id AND a.weekday = v.wd AND a.start_min = v.s);

-- ---- Household members (juniors under Daniel's account) ----------------------
DO $$
DECLARE dan uuid;
BEGIN
  SELECT id INTO dan FROM property.customer WHERE email='daniel.okafor@example.com';
  IF dan IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.range_household_member WHERE customer_id=dan) THEN
    INSERT INTO property.range_household_member (customer_id, full_name, date_of_birth, emergency_contact, medical_notes)
      VALUES (dan, 'Ada Okafor', (CURRENT_DATE - INTERVAL '11 years')::date, 'Daniel Okafor 0400 111 222', NULL),
             (dan, 'Leo Okafor', (CURRENT_DATE - INTERVAL '9 years')::date,  'Daniel Okafor 0400 111 222', 'Asthma — carries inhaler');
  END IF;
END $$;

-- ---- Kids Club program + sessions -------------------------------------------
INSERT INTO property.range_program (name, program_type, age_min, age_max, capacity, price, inclusions, status)
SELECT 'Kids Club — Summer Term', 'kids_club', 7, 14, 12, 120.00,
       'Six coached junior sessions, balls included, end-of-term certificate.', 'open'
WHERE NOT EXISTS (SELECT 1 FROM property.range_program WHERE name='Kids Club — Summer Term');

DO $$
DECLARE prog uuid; i int;
BEGIN
  SELECT id INTO prog FROM property.range_program WHERE name='Kids Club — Summer Term';
  IF prog IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.range_program_session WHERE program_id=prog) THEN
    FOR i IN 0..5 LOOP
      INSERT INTO property.range_program_session (program_id, session_date, start_min, end_min, sort_order)
        VALUES (prog, (CURRENT_DATE + (i*7) * INTERVAL '1 day')::date, 600, 660, (i+1)*10);
    END LOOP;
  END IF;
END $$;

-- ---- Enrol Daniel's two juniors into the Kids Club --------------------------
DO $$
DECLARE prog uuid; dan uuid; ada uuid; leo uuid; seq int;
BEGIN
  SELECT id INTO prog FROM property.range_program WHERE name='Kids Club — Summer Term';
  SELECT id INTO dan FROM property.customer WHERE email='daniel.okafor@example.com';
  SELECT id INTO ada FROM property.range_household_member WHERE full_name='Ada Okafor';
  SELECT id INTO leo FROM property.range_household_member WHERE full_name='Leo Okafor';
  IF prog IS NOT NULL AND ada IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.range_enrolment WHERE program_id=prog) THEN
    INSERT INTO property.range_enrolment (reference, program_id, customer_id, member_id, participant_name, status, waiver_version)
      VALUES ('EN000001', prog, dan, ada, 'Ada Okafor', 'enrolled', 'v1'),
             ('EN000002', prog, dan, leo, 'Leo Okafor', 'enrolled', 'v1');
  END IF;
END $$;

-- ---- Sample lessons ---------------------------------------------------------
DO $$
DECLARE marcus uuid; priya uuid; bay23 uuid;
BEGIN
  SELECT id INTO marcus FROM property.range_coach WHERE email='marcus.webb@example.com';
  SELECT id INTO priya FROM property.customer WHERE email='priya.nair.range@example.com';
  SELECT id INTO bay23 FROM property.range_bay WHERE bay_number=23;
  IF marcus IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.range_lesson) THEN
    INSERT INTO property.range_lesson (reference, coach_id, customer_id, bay_id, lesson_type, lesson_date, start_min, duration_min, price, status)
      VALUES ('LS000001', marcus, priya, bay23, 'individual', (CURRENT_DATE + INTERVAL '2 days')::date, 600, 60, 95.00, 'booked'),
             ('LS000002', marcus, NULL,  bay23, 'group',      (CURRENT_DATE + INTERVAL '4 days')::date, 600, 90, 45.00, 'booked');
  END IF;
END $$;

-- ---- Gift vouchers ----------------------------------------------------------
INSERT INTO property.range_voucher (code, voucher_type, value, remaining, recipient_name, expires_on, status)
SELECT 'GIFT-50-HP', 'dollar', 50.00, 50.00, 'Bearer', (CURRENT_DATE + INTERVAL '3 years')::date, 'active'
WHERE NOT EXISTS (SELECT 1 FROM property.range_voucher WHERE code='GIFT-50-HP');
INSERT INTO property.range_voucher (code, voucher_type, value, remaining, product_id, recipient_name, expires_on, status)
SELECT 'GIFT-BUCKETS', 'product', 5, 5, p.id, 'Bearer', (CURRENT_DATE + INTERVAL '3 years')::date, 'active'
FROM property.range_product p WHERE p.code='large_bucket'
  AND NOT EXISTS (SELECT 1 FROM property.range_voucher WHERE code='GIFT-BUCKETS');

-- ---- A promotion ------------------------------------------------------------
INSERT INTO property.range_promotion (code, name, discount_type, discount_value, starts_on, ends_on, max_uses, is_active)
SELECT 'WELCOME10', 'Welcome 10% off', 'percent', 10, CURRENT_DATE, (CURRENT_DATE + INTERVAL '3 months')::date, 500, true
WHERE NOT EXISTS (SELECT 1 FROM property.range_promotion WHERE code='WELCOME10');

-- ---- Notification templates -------------------------------------------------
INSERT INTO property.range_notification_template (code, name, channel, subject, body, is_active) VALUES
  ('booking_confirm', 'Booking confirmation', 'email', 'Your Hudson Park booking {reference}',
   'Hi {name}, your bay is booked for {date} at {time}. Reference {reference}.', true),
  ('booking_reminder', 'Booking reminder', 'sms', NULL,
   'Reminder: Hudson Park bay {time} today. Ref {reference}.', true),
  ('lesson_confirm', 'Lesson confirmation', 'email', 'Your lesson with {coach}',
   'Hi {name}, your lesson is confirmed for {date} at {time} with {coach}.', true),
  ('low_balance', 'Low ball-credit reminder', 'email', 'Your ball credit is running low',
   'Hi {name}, you have {balance} balls remaining. Top up any time at the counter or online.', true),
  ('closure_notice', 'Range closure notice', 'email', 'Hudson Park — closure notice',
   '{message}', true)
ON CONFLICT (code) DO NOTHING;

-- ---- Devices (dispensers on a sample of bays, a kiosk, a counter terminal) ---
INSERT INTO property.range_device (identifier, device_type, bay_id, status, firmware, last_seen, health)
SELECT 'DSP-05', 'dispenser', b.id, 'online', 'v2.3.1', now(), 'Balls: 82%'
FROM property.range_bay b WHERE b.bay_number=5
  AND NOT EXISTS (SELECT 1 FROM property.range_device WHERE identifier='DSP-05');
INSERT INTO property.range_device (identifier, device_type, bay_id, status, firmware, last_seen, health)
SELECT 'DSP-09', 'dispenser', b.id, 'fault', 'v2.3.1', now() - INTERVAL '2 hours', 'Jam detected'
FROM property.range_bay b WHERE b.bay_number=9
  AND NOT EXISTS (SELECT 1 FROM property.range_device WHERE identifier='DSP-09');
INSERT INTO property.range_device (identifier, device_type, bay_id, status, firmware, last_seen, health)
SELECT 'KIOSK-01', 'kiosk', NULL, 'online', 'k1.0.4', now(), 'OK'
WHERE NOT EXISTS (SELECT 1 FROM property.range_device WHERE identifier='KIOSK-01');
INSERT INTO property.range_device (identifier, device_type, bay_id, status, firmware, last_seen, health)
SELECT 'POS-01', 'terminal', NULL, 'online', 't3.2.0', now(), 'OK'
WHERE NOT EXISTS (SELECT 1 FROM property.range_device WHERE identifier='POS-01');

-- ---- A couple of counter orders (paid + part-paid) --------------------------
DO $$
DECLARE priya uuid; oid uuid;
BEGIN
  SELECT id INTO priya FROM property.customer WHERE email='priya.nair.range@example.com';
  IF priya IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.range_order WHERE reference='OR000001') THEN
    INSERT INTO property.range_order (reference, customer_id, description, total, gst_amount, amount_paid, status, channel)
      VALUES ('OR000001', priya, 'Small bucket + iron hire', 30.00, 0, 30.00, 'paid', 'counter')
      RETURNING id INTO oid;
    INSERT INTO property.range_payment (order_id, amount, method, status) VALUES (oid, 30.00, 'card', 'captured');
  END IF;
END $$;
-- @demo-end
