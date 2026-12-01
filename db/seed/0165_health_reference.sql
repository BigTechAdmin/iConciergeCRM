-- =============================================================================
-- 0165_health_reference.sql — the risk classes, the assessment headings, and
-- the three fees an inspection program raises.
--
-- =============================================================================
-- WHAT SHIPS AS A FIGURE AND WHAT DOES NOT
-- =============================================================================
-- THE BANDS SHIP, in migration 0321's settings, at the published figures of the
-- rating scheme as participating councils run it: five stars at 0 to 3 points,
-- four at 4 to 8, three at 9 to 15, and no grade above 15 or on any critical
-- failure. They ship because they are the scheme's and not this product's
-- invention, and because a council running the scheme with different bands would
-- be running a different scheme. A council that has adopted different ones
-- changes them in one place.
--
-- THE FREQUENCIES DO NOT SHIP AS LAW. How often a premises is inspected is the
-- council's own program decision, made inside whatever framework the Food
-- Authority has it working to, and it turns on the council's own resources as
-- much as on the risk. So the risk classes below ship with the months the
-- council most commonly uses and the screen says plainly that they are the
-- council's to set. A frequency built into a product is a frequency nobody at
-- the council chose, and the first thing it does is tell an officer a premises
-- is not due when the council's own policy says it is.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. THE RISK CLASSES
-- ---------------------------------------------------------------------------
/* Four, descending, which is the shape every framework this is likely to sit
   inside has, whatever it calls the classes. `priority_code` is left for the
   council to put its own framework's label in, because this product does not
   tell a council which framework it is in. */
INSERT INTO property.premises_risk_class (code, name, inspection_months, guidance, seq)
SELECT v.code, v.name, v.months, v.guidance, v.seq
  FROM (VALUES
    ('HIGH', 'Highest risk', 6,
     'Premises handling potentially hazardous food for people who are more vulnerable to foodborne illness: '
     || 'hospital and aged care kitchens, childcare kitchens, and premises preparing ready-to-eat food from raw '
     || 'ingredients at volume. Twice a year is the frequency most councils settle on. CONFIRM THIS AGAINST YOUR '
     || 'COUNCIL''S OWN PROGRAM before the first inspection is scheduled from it.', 10),
    ('MEDIUM', 'Medium risk', 12,
     'The ordinary retail food premises: cafes, takeaways, restaurants, bakeries, delicatessens. Once a year.', 20),
    ('LOW', 'Lower risk', 24,
     'Premises handling only low-risk or pre-packaged food: a newsagent with confectionery, a bottle shop, a '
     || 'service station selling packaged goods.', 30),
    ('ON_REQUEST', 'Inspected on request or on complaint only', NULL,
     'A premises the council does not put on a routine cycle at all. The months are deliberately BLANK rather than '
     || 'set to something large: a premises in this class never becomes due, and the worklist reports it as having '
     || 'no frequency rather than quietly treating it as up to date.', 40)
  ) AS v(code, name, months, guidance, seq)
 WHERE NOT EXISTS (SELECT 1 FROM property.premises_risk_class c WHERE c.code = v.code);

-- ---------------------------------------------------------------------------
-- 2. THE FEES
-- ---------------------------------------------------------------------------
/* Three, in the Environmental Health & Food module that already exists, and the
   distinction between the first two is the one a council is asked about.

   A RE-INSPECTION fee is charged because the business made a second visit
   necessary. A RATING REVIEW INSPECTION fee is charged because the business
   ASKED for a second visit, and it is paid BEFORE the visit rather than
   invoiced after it, which is the one thing about it the module enforces.

   All three are the council's own adopted fees, so they ship with no amounts.
   `allow_waiver` is true on all three: a council waives a re-inspection fee
   when the second visit was its own idea, and it is entitled to. */
INSERT INTO property.fee (fee_code, name, module_code, fee_kind, gst_treatment, is_statutory, allow_waiver, is_active, description)
SELECT v.code, v.name, 'health', 'flat', 'gst_free', false, true, true, v.descr
  FROM (VALUES
    ('HEALTH_REINSPECTION', 'Re-inspection of premises',
     'Adopted by the council. Charged where a further visit was needed because what was found at the first one had '
     || 'not been put right. Not charged for a routine inspection.'),
    ('HEALTH_RATING_REVIEW', 'Rating review inspection, requested by the business',
     'Adopted by the council. PAID BEFORE THE INSPECTION, because the business is asking for it: the module will not '
     || 'record a rating review inspection against an unpaid charge. The rating may go DOWN as a result, and the '
     || 'business is told so before it pays.'),
    ('HEALTH_REGISTRATION', 'Annual administration of a premises registration',
     'Adopted by the council, where the council charges one. The registration itself is a permit and is charged '
     || 'through the permit register; this is for a council that charges an inspection program administration fee '
     || 'separately.')
  ) AS v(code, name, descr)
 WHERE NOT EXISTS (SELECT 1 FROM property.fee f WHERE f.fee_code = v.code);

UPDATE property.fee f SET module_id = m.id
  FROM property.fee_module m
 WHERE m.code = 'health' AND f.module_code = 'health' AND f.module_id IS NULL;

-- ---------------------------------------------------------------------------
-- 3. THE COUNCIL'S WORDING
-- ---------------------------------------------------------------------------
/* The publishing sentence ships with the honest version of what this product
   does and does not do, because a council reading a blank would assume the
   product publishes. The return wording ships blank: what a council reports,
   to whom and how often is the council's arrangement and not something to
   guess at. */
UPDATE property.premises_settings
   SET publish_wording = COALESCE(publish_wording,
         'Ratings are published on the council''s own website. LGERP prepares the list and publishes nothing itself: '
         || 'download it and publish it through whatever the council uses for its website.'),
       scheme_name = COALESCE(scheme_name, 'Scores on Doors')
 WHERE id = 1;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean`
-- ---------------------------------------------------------------------------
-- 4. DEMONSTRATION DATA
-- ---------------------------------------------------------------------------
/* Four premises at four points in the program, so the register, the worklist,
   the dashboard and the drawer all open with something in them, and so the four
   states a council actually asks about are each on screen:

   a five-star cafe, a three-star takeaway with points against it, a premises
   with a CRITICAL FAILURE and therefore no grade on a total that would have
   been three stars, and one overdue for its routine inspection with no rating
   at all.

   The third is the one worth having in the demonstration data: it is the case a
   product gets wrong, and a council looking at the screen can see that ten
   points produced three stars at the takeaway and no certificate at all here,
   because one of the ten was a critical failure. */
DO $$
DECLARE med uuid; high uuid; low uuid;
        p1 uuid; p2 uuid; p3 uuid; p4 uuid; cust uuid;
        prem uuid; insp uuid;
BEGIN
  SELECT id INTO med  FROM property.premises_risk_class WHERE code = 'MEDIUM';
  SELECT id INTO high FROM property.premises_risk_class WHERE code = 'HIGH';
  SELECT id INTO low  FROM property.premises_risk_class WHERE code = 'LOW';
  SELECT id INTO cust FROM property.customer ORDER BY created_at LIMIT 1;
  IF med IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM property.premises) THEN RETURN; END IF;
  SELECT id INTO p1 FROM property.property WHERE formatted_address IS NOT NULL ORDER BY property_number LIMIT 1;
  SELECT id INTO p2 FROM property.property WHERE formatted_address IS NOT NULL ORDER BY property_number OFFSET 1 LIMIT 1;
  SELECT id INTO p3 FROM property.property WHERE formatted_address IS NOT NULL ORDER BY property_number OFFSET 2 LIMIT 1;
  SELECT id INTO p4 FROM property.property WHERE formatted_address IS NOT NULL ORDER BY property_number OFFSET 3 LIMIT 1;

  -- (a) A cafe with nothing found: five stars.
  INSERT INTO property.premises
    (premises_number, trading_name, premises_kind, property_id, address_text, customer_id,
     proprietor_name, risk_class_id, status, in_rating_scheme, publish_consent, next_due_on, opened_on)
  VALUES (meta.next_sequence_value('PREMISES_NUMBER'), 'The Kentucky Street Cafe', 'food_retail', p1,
     (SELECT formatted_address FROM property.property WHERE id = p1), cust,
     'Demonstration Proprietor', med, 'active', true, true, current_date + 275, current_date - 900)
  RETURNING id INTO prem;
  INSERT INTO property.premises_inspection
    (inspection_number, premises_id, kind, announced, inspected_on, officer_name, trading_name,
     proprietor_name, present_name, present_role, points, critical_failure, stars, rating_band,
     certificate_issued_at, next_due_on, detail)
  VALUES (meta.next_sequence_value('INSPECTION_NUMBER'), prem, 'routine', false, current_date - 90,
     'Demonstration data', 'The Kentucky Street Cafe', 'Demonstration Proprietor', 'The manager', 'Manager',
     0, false, 5, 'Excellent', now() - interval '90 days', current_date + 275,
     'Nothing found. Temperature records complete, cool room at 3 degrees, all surfaces clean.')
  RETURNING id INTO insp;
  INSERT INTO property.premises_event (premises_id, kind, detail, officer_name) VALUES
    (prem, 'registered', 'Premises added to the register.', 'Demonstration data'),
    (prem, 'inspected', 'Routine inspection: 0 points, five stars (Excellent). Certificate issued.', 'Demonstration data');

  -- (b) A takeaway with points against it: three stars.
  INSERT INTO property.premises
    (premises_number, trading_name, premises_kind, property_id, address_text,
     proprietor_name, risk_class_id, status, in_rating_scheme, publish_consent, next_due_on, opened_on)
  VALUES (meta.next_sequence_value('PREMISES_NUMBER'), 'Marsh Street Takeaway', 'food_retail', p2,
     (SELECT formatted_address FROM property.property WHERE id = p2),
     'Demonstration Proprietor', med, 'active', true, true, current_date + 320, current_date - 1400)
  RETURNING id INTO prem;
  INSERT INTO property.premises_inspection
    (inspection_number, premises_id, kind, announced, inspected_on, officer_name, trading_name,
     proprietor_name, present_name, present_role, points, critical_failure, stars, rating_band,
     certificate_issued_at, next_due_on, detail)
  VALUES (meta.next_sequence_value('INSPECTION_NUMBER'), prem, 'routine', false, current_date - 45,
     'Demonstration data', 'Marsh Street Takeaway', 'Demonstration Proprietor', 'The proprietor', 'Proprietor',
     11, false, 3, 'Good', now() - interval '45 days', current_date + 320,
     'Several matters found, none critical. A re-inspection was not required but the items are to be put right.')
  RETURNING id INTO insp;
  INSERT INTO property.premises_inspection_item (inspection_id, area_code, detail, points, is_critical, rectify_by) VALUES
    (insp, 'cleaning', 'Grease build-up behind the fryer and on the wall surface above it.', 4, false, current_date - 31),
    (insp, 'maintenance', 'Floor coving lifting at the rear of the preparation area, no longer sealed.', 4, false, current_date - 17),
    (insp, 'waste', 'Bin enclosure gate not self-closing and the area not kept clean.', 3, false, current_date - 31);
  INSERT INTO property.premises_event (premises_id, kind, detail, officer_name) VALUES
    (prem, 'registered', 'Premises added to the register.', 'Demonstration data'),
    (prem, 'inspected', 'Routine inspection: 11 points, three stars (Good). Certificate issued.', 'Demonstration data');

  -- (c) THE ONE THE DEMONSTRATION DATA EXISTS FOR. Ten points and a critical
  --     failure: no grade, and no certificate. The takeaway above scored eleven
  --     points and got three stars, so a product that only summed points would
  --     have put three stars and a certificate in this window too. Eight of the
  --     ten are one finding, at the council's critical figure, and that is what
  --     decided it.
  INSERT INTO property.premises
    (premises_number, trading_name, premises_kind, property_id, address_text,
     proprietor_name, risk_class_id, status, in_rating_scheme, publish_consent, next_due_on, opened_on)
  VALUES (meta.next_sequence_value('PREMISES_NUMBER'), 'Dangar Street Charcoal Chicken', 'food_retail', p3,
     (SELECT formatted_address FROM property.property WHERE id = p3),
     'Demonstration Proprietor', high, 'active', true, false, current_date + 120, current_date - 300)
  RETURNING id INTO prem;
  INSERT INTO property.premises_inspection
    (inspection_number, premises_id, kind, announced, inspected_on, officer_name, trading_name,
     proprietor_name, present_name, present_role, points, critical_failure, stars, rating_band,
     next_due_on, detail)
  VALUES (meta.next_sequence_value('INSPECTION_NUMBER'), prem, 'routine', false, current_date - 10,
     'Demonstration data', 'Dangar Street Charcoal Chicken', 'Demonstration Proprietor', 'The cook', 'Food handler',
     10, true, 0, 'No grade', current_date + 120,
     'Cooked chicken held at 24 degrees in the display cabinet for an unknown period. The cabinet was emptied and '
     || 'the food destroyed in front of the officer. A re-inspection is required and has been booked.')
  RETURNING id INTO insp;
  INSERT INTO property.premises_inspection_item (inspection_id, area_code, detail, points, is_critical, rectify_by) VALUES
    (insp, 'temperature', 'Cooked chicken at 24 degrees in the hot display cabinet. Destroyed on site.', 8, true, current_date - 10),
    (insp, 'hygiene', 'No hand towel at the hand basin in the preparation area.', 2, false, current_date - 3);
  INSERT INTO property.premises_event (premises_id, kind, detail, officer_name) VALUES
    (prem, 'registered', 'Premises added to the register.', 'Demonstration data'),
    (prem, 'inspected',
     'Routine inspection: 10 points WITH A CRITICAL FAILURE, so no grade and no certificate. '
     || 'The total alone would have been three stars; the critical failure is what decided it.', 'Demonstration data');

  -- (d) One overdue for its routine inspection, never rated.
  INSERT INTO property.premises
    (premises_number, trading_name, premises_kind, property_id, address_text,
     proprietor_name, risk_class_id, status, in_rating_scheme, next_due_on, opened_on)
  VALUES (meta.next_sequence_value('PREMISES_NUMBER'), 'Beardy Street Newsagency', 'food_retail', p4,
     (SELECT formatted_address FROM property.property WHERE id = p4),
     'Demonstration Proprietor', low, 'active', false, current_date - 40, current_date - 2000)
  RETURNING id INTO prem;
  INSERT INTO property.premises_event (premises_id, kind, detail, officer_name) VALUES
    (prem, 'registered', 'Premises added to the register. Never inspected; now overdue.', 'Demonstration data');

  -- (e) A skin penetration premises, so the register is not only food.
  INSERT INTO property.premises
    (premises_number, trading_name, premises_kind, address_text,
     proprietor_name, risk_class_id, status, in_rating_scheme, next_due_on, opened_on)
  VALUES (meta.next_sequence_value('PREMISES_NUMBER'), 'Rusden Street Tattoo', 'skin_penetration',
     'Rusden St, Armidale', 'Demonstration Proprietor', med, 'active', false, current_date + 60, current_date - 500);
END $$;
-- @demo-end
