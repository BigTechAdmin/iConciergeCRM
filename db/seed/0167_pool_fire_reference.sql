-- =============================================================================
-- 0167_pool_fire_reference.sql — the reference data for pool barriers and fire
-- safety statements, and the demonstration data for both registers.
--
-- WHAT SHIPS AND WHAT DOES NOT, stated once:
--
--   THE POOL CLASSES ship with the months and with the council's own citation as
--   GUIDANCE, and they ship UNCONFIRMED and NOT mandatory. The confirmation does
--   not gate the inspection program, deliberately: a program that produced no
--   work until somebody ticked a box would be the failure migration 0321 spent a
--   whole module warning about. What it gates is the ASSERTION. A class counts
--   as one the Act requires only once a person at the council has read the
--   council's own adopted program and said so, and the annual report figures
--   under s 428 are counted off confirmed classes alone, because a council whose
--   statutory annual report says "we inspected 140 premises with more than two
--   dwellings" needs that 140 to have been counted off a class somebody checked.
--
--   THE FEES ship with no amounts, like every other fee in this product. Here
--   there is a second reason beyond the usual one: the Act caps the inspection
--   fee at a figure the Regulation prescribes, NOT ONE OF the five council
--   programs read while this was built states that figure, and a product that
--   guessed a statutory cap would be inviting a council to overcharge.
--
--   THE SCHEDULE TEMPLATE ships as nothing at all. A fire safety schedule is the
--   building's own, created by its consent, and a template of measures would be
--   a product telling a council what is in a building it has never seen. What
--   ships is the shape: a measure, its standard of performance, and whether it is
--   critical.
--
--   THE WORDING ships blank on both documents, for the reason it does everywhere
--   else: wording this product invented would be wording a council had to
--   defend.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. THE POOL CLASSES
-- ---------------------------------------------------------------------------
/* Six, and the first two are the only ones every source read agrees on. The
   months on those two are seeded because all five council programs and the legal
   commentary say three years and cite the same subsection; everything else here
   is a priority a council sets for itself, and the months are deliberately NULL
   on all four, because "on request or on complaint" is what most of a pool
   program actually is.

   The disagreements are written into the guidance rather than resolved, because
   resolving them is the council's job and this product cannot read the Act. */
INSERT INTO property.pool_class (code, name, inspection_months, statutory_basis, guidance, seq)
SELECT v.code, v.name, v.months, v.basis, v.guidance, v.seq
  FROM (VALUES
    ('TOURIST', 'Tourist and visitor accommodation', 36,
     's 22B(2) Swimming Pools Act 1992',
     'Every council program read while this was built puts this class on a three-year cycle and cites the same '
     || 'subsection. CHECK ONE THING BEFORE CONFIRMING: whether your program treats a caravan park or a camping '
     || 'ground as tourist and visitor accommodation. Two councils'' published programs disagree, one listing caravan '
     || 'parks in the mandatory class and the other excluding camping grounds, caravan parks and eco-tourist '
     || 'facilities from it. If your council includes them, say so in this class or give them one of their own.', 10),
    ('MULTI_DWELLING', 'Premises with more than two dwellings', 36,
     's 22B(2) Swimming Pools Act 1992',
     'Three years, cited to the same subsection. CHECK THE THRESHOLD BEFORE CONFIRMING: the councils'' own programs '
     || 'say "more than two dwellings" in one place and "two or more dwellings" in another, sometimes in the same '
     || 'document. The difference is every duplex in the area, which is not a rounding error, and it is the kind of '
     || 'thing only somebody reading the Act can settle.', 20),
    ('MOVEABLE_DWELLING', 'Premises with a moveable dwelling', NULL,
     's 22B Swimming Pools Act 1992',
     'On the program at the council''s own frequency. Set the months if your adopted program gives this class a '
     || 'cycle; leave them blank if these are inspected on request or on complaint.', 30),
    ('CHILD_CARE', 'Child care and family day care premises', NULL, NULL,
     'THE CLASS THE PROGRAMS DISAGREE MOST ABOUT. One council''s program states that family day care operators are '
     || 'required to have the pool assessed every three years; another lists child care and family day care among the '
     || 'classes it inspects "where resources permit". Neither cites a section. The months and the basis are blank '
     || 'here until your council decides which of those it is, because scheduling it wrongly means either a visit '
     || 'nobody was obliged to make or a pool at a child care centre nobody went to.', 40),
    ('NO_CERTIFICATE', 'Registered, with no current certificate or occupation certificate', NULL, NULL,
     'Not a class of premises but a class of RECORD, and it is how most councils actually fill a day. A pool with a '
     || 'current certificate of compliance, or a relevant occupation certificate inside the council''s own period, is '
     || 'off the program; what is left is this. Leave the months blank and work it from the worklist.', 50),
    ('PRIVATE_DWELLING', 'A single private dwelling', NULL, NULL,
     'The largest class and the one with no mandatory cycle in any program read. Most councils inspect these on '
     || 'request, before a sale or a lease, on complaint, or in a geographic sweep. Leave the months blank unless '
     || 'your council has adopted a cycle for them, and be clear what that commits the council to: a cycle over every '
     || 'private pool in the area is the largest single commitment in this module.', 60)
  ) AS v(code, name, months, basis, guidance, seq)
 WHERE NOT EXISTS (SELECT 1 FROM property.pool_class c WHERE c.code = v.code);

-- ---------------------------------------------------------------------------
-- 2. THE FEES
-- ---------------------------------------------------------------------------
/* Four, in the Building & Construction module that already exists, because a
   pool barrier inspection and a fire safety statement are building compliance
   and that is where a council's own fees and charges schedule puts them.

   ALL FOUR SHIP WITH NO AMOUNT, and the first two have a second reason beyond
   the usual one: s 22F lets a council charge a fee NO GREATER THAN THE MAXIMUM
   THE REGULATION PRESCRIBES, and that maximum is not stated on any of the five
   council programs read. A product that shipped a guess at a statutory cap
   would be inviting a council to overcharge somebody and then defend it.

   `allow_waiver` is true on all four. A council waives a re-inspection fee when
   the second visit was its own idea, and it is entitled to. */
INSERT INTO property.fee (fee_code, name, module_code, fee_kind, gst_treatment, is_statutory, allow_waiver, is_active, description)
SELECT v.code, v.name, 'building', 'flat', 'gst_free', v.statutory, true, true, v.descr
  FROM (VALUES
    ('POOL_INSPECTION', 'Swimming pool barrier inspection', true,
     'CAPPED BY THE REGULATION under s 22F of the Swimming Pools Act 1992, and the cap is not something this product '
     || 'knows: it is not stated on any of the published council programs this module was built against. Enter your '
     || 'council''s adopted figure, which must be no greater than the prescribed maximum.'),
    ('POOL_REINSPECTION', 'Swimming pool barrier re-inspection', true,
     'The second visit after a notice of non-compliance. Capped on the same terms as the first inspection, and a '
     || 'council that chooses not to charge for it should enter nil rather than leaving it blank.'),
    ('FIRE_STATEMENT_LODGEMENT', 'Annual fire safety statement lodgement', false,
     'Adopted by the council, where the council charges one. Most councils take a statement free of charge and some '
     || 'charge an administration fee; Fire and Rescue NSW charges nothing for its copy. Enter nil if your council '
     || 'does not charge, which is how a council shows the decision was deliberate.'),
    ('FIRE_SCHEDULE_SEARCH', 'Fire safety schedule search or copy', false,
     'Adopted by the council. For a purchaser, a strata manager or a practitioner asking the council for the current '
     || 'schedule for a building, which is the request this register will receive most often.')
  ) AS v(code, name, statutory, descr)
 WHERE NOT EXISTS (SELECT 1 FROM property.fee f WHERE f.fee_code = v.code);

UPDATE property.fee f SET module_id = m.id
  FROM property.fee_module m
 WHERE m.code = 'building' AND f.module_code = 'building' AND f.module_id IS NULL;

-- ---------------------------------------------------------------------------
-- 3. THE COUNCIL'S WORDING
-- ---------------------------------------------------------------------------
/* Both blank, and nothing is written over a council that has already filled one
   in. What a council says on a certificate of compliance and what it says to an
   owner whose fire safety statement is overdue are statements the council makes
   and has to stand behind. */
UPDATE property.pool_fire_settings
   SET certificate_wording = COALESCE(certificate_wording, NULL),
       overdue_wording = COALESCE(overdue_wording, NULL)
 WHERE id = 1;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean`
-- ---------------------------------------------------------------------------
-- 4. DEMONSTRATION DATA
-- ---------------------------------------------------------------------------
/* Four pools and two buildings, at the points in each cycle a council actually
   asks about, so both registers, both worklists and the dashboard open with
   something in them.

   THE ONE WORTH HAVING IS THE THIRD POOL. It has a certificate of compliance
   that EXPIRED four months ago, which is the state this register exists to find
   and the one a product without an expiry date on the instrument cannot
   represent at all. Beside it is a pool with a certificate that is current, so
   the two can be read side by side.

   AND THE SECOND BUILDING is one whose schedule is dated three years ago and
   which has never lodged a statement. It is the commonest building-compliance
   failure in the state, it is three years overdue rather than one, and a council
   that computed the due date from a calendar year or from the last lodgement
   would have shown it as either not due or not on the register at all. */
DO $$
DECLARE multi uuid; tourist uuid; priv uuid;
        p1 uuid; p2 uuid; p3 uuid; p4 uuid; cust uuid;
        pool uuid; insp uuid; bldg uuid;
BEGIN
  SELECT id INTO multi   FROM property.pool_class WHERE code = 'MULTI_DWELLING';
  SELECT id INTO tourist FROM property.pool_class WHERE code = 'TOURIST';
  SELECT id INTO priv    FROM property.pool_class WHERE code = 'PRIVATE_DWELLING';
  SELECT id INTO cust    FROM property.customer ORDER BY created_at LIMIT 1;
  IF multi IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM property.pool) THEN RETURN; END IF;
  SELECT id INTO p1 FROM property.property WHERE formatted_address IS NOT NULL ORDER BY property_number LIMIT 1;
  SELECT id INTO p2 FROM property.property WHERE formatted_address IS NOT NULL ORDER BY property_number OFFSET 1 LIMIT 1;
  SELECT id INTO p3 FROM property.property WHERE formatted_address IS NOT NULL ORDER BY property_number OFFSET 2 LIMIT 1;
  SELECT id INTO p4 FROM property.property WHERE formatted_address IS NOT NULL ORDER BY property_number OFFSET 3 LIMIT 1;

  -- (a) A motel pool with a current certificate, issued by the council.
  INSERT INTO property.pool
    (pool_number, property_id, address_text, customer_id, owner_name, state_register_ref,
     registered_on, pool_kind, barrier_detail, pool_class_id, status, next_due_on)
  VALUES (meta.next_sequence_value('POOL_NUMBER'), p1,
     (SELECT formatted_address FROM property.property WHERE id = p1), cust,
     'Demonstration Owner', 'SPR-2014-118221', current_date - 1200, 'in_ground',
     'Powder-coated aluminium fence to three sides and the rendered wall of the laundry block to the fourth, with one '
     || 'self-closing gate opening outwards from the pool.',
     tourist, 'active', current_date + 600)
  RETURNING id INTO pool;
  INSERT INTO property.pool_inspection
    (inspection_number, pool_id, reason, inspected_on, issued_by, officer_name, owner_name,
     present_name, outcome, certificate_number, certificate_issued_at, certificate_expires_on,
     next_due_on, detail)
  VALUES (meta.next_sequence_value('POOL_INSPECTION_NUMBER'), pool, 'program', current_date - 495,
     'council', 'Demonstration data', 'Demonstration Owner', 'The manager', 'complied',
     meta.next_sequence_value('POOL_CERTIFICATE_NUMBER'), now() - interval '495 days',
     current_date + 600, current_date + 600,
     'Barrier compliant. Gate self-closed and self-latched from every start position tested.')
  RETURNING id INTO insp;
  INSERT INTO property.pool_event (pool_id, kind, detail, officer_name) VALUES
    (pool, 'registered', 'Pool added to the register from the owner''s certificate of registration.', 'Demonstration data'),
    (pool, 'certificate', 'Certificate of compliance issued following a program inspection. Runs to the expiry date and no further.', 'Demonstration data');

  -- (b) A block of units whose certificate came from a private certifier.
  INSERT INTO property.pool
    (pool_number, property_id, address_text, owner_name, state_register_ref, registered_on,
     pool_kind, barrier_detail, pool_class_id, status, next_due_on)
  VALUES (meta.next_sequence_value('POOL_NUMBER'), p2,
     (SELECT formatted_address FROM property.property WHERE id = p2),
     'Demonstration Owners Corporation', 'SPR-2016-204488', current_date - 900, 'in_ground',
     'Glass balustrade fence with two self-closing gates, one from the car park and one from the common lobby.',
     multi, 'active', current_date + 320)
  RETURNING id INTO pool;
  INSERT INTO property.pool_inspection
    (inspection_number, pool_id, reason, inspected_on, issued_by, certifier_name,
     certifier_accreditation, owner_name, outcome, certificate_number, certificate_issued_at,
     certificate_expires_on, next_due_on, detail)
  VALUES (meta.next_sequence_value('POOL_INSPECTION_NUMBER'), pool, 'request', current_date - 775,
     'certifier', 'Demonstration Certifier', 'Registered certifier, demonstration accreditation number',
     'Demonstration Owners Corporation', 'complied',
     meta.next_sequence_value('POOL_CERTIFICATE_NUMBER'), now() - interval '775 days',
     current_date + 320, current_date + 320,
     'Inspected and certified by a private certifier. The certificate was forwarded to the council, which is how it '
     || 'reached this register: the council did not inspect this pool.')
  RETURNING id INTO insp;
  INSERT INTO property.pool_event (pool_id, kind, detail, officer_name) VALUES
    (pool, 'registered', 'Pool added to the register.', 'Demonstration data'),
    (pool, 'certificate',
     'Certificate of compliance received from a private certifier. The council did not inspect this pool and the '
     || 'certifier''s name and accreditation are kept as they stood on the day.', 'Demonstration data');

  -- (c) THE ONE THE DEMONSTRATION DATA EXISTS FOR. A certificate that has run
  --     out, on a pool nobody has looked at since. Four months past expiry, so
  --     it is on the worklist rather than merely close to it.
  INSERT INTO property.pool
    (pool_number, property_id, address_text, owner_name, state_register_ref, registered_on,
     pool_kind, barrier_detail, pool_class_id, status, next_due_on)
  VALUES (meta.next_sequence_value('POOL_NUMBER'), p3,
     (SELECT formatted_address FROM property.property WHERE id = p3),
     'Demonstration Owner', 'SPR-2015-166042', current_date - 1050, 'in_ground',
     'Timber paling fence to the rear boundary and a steel pool fence to the house side, with a gate from the deck.',
     multi, 'active', current_date - 120)
  RETURNING id INTO pool;
  INSERT INTO property.pool_inspection
    (inspection_number, pool_id, reason, inspected_on, issued_by, officer_name, owner_name,
     outcome, certificate_number, certificate_issued_at, certificate_expires_on, next_due_on, detail)
  VALUES (meta.next_sequence_value('POOL_INSPECTION_NUMBER'), pool, 'program', current_date - 1215,
     'council', 'Demonstration data', 'Demonstration Owner', 'complied',
     meta.next_sequence_value('POOL_CERTIFICATE_NUMBER'), now() - interval '1215 days',
     current_date - 120, current_date - 120,
     'Barrier compliant at the time. The certificate has since run out and nobody has been back.')
  RETURNING id INTO insp;
  INSERT INTO property.pool_event (pool_id, kind, detail, officer_name) VALUES
    (pool, 'registered', 'Pool added to the register.', 'Demonstration data'),
    (pool, 'certificate', 'Certificate of compliance issued.', 'Demonstration data'),
    (pool, 'note',
     'THE CERTIFICATE HAS EXPIRED and this pool is overdue. A certificate of compliance runs for a term, unlike a '
     || 'food premises rating, which is why this register carries an expiry date and the worklist can find this pool '
     || 'at all.', 'Demonstration data');

  -- (d) A private pool with a notice of non-compliance and two matters on it,
  --     one of them a significant risk.
  INSERT INTO property.pool
    (pool_number, property_id, address_text, owner_name, state_register_ref, registered_on,
     pool_kind, barrier_detail, pool_class_id, status, next_due_on)
  VALUES (meta.next_sequence_value('POOL_NUMBER'), p4,
     (SELECT formatted_address FROM property.property WHERE id = p4),
     'Demonstration Owner', 'SPR-2019-331907', current_date - 400, 'above_ground',
     'Above-ground pool with a fixed ladder and a mesh fence on three sides.',
     priv, 'active', current_date - 20)
  RETURNING id INTO pool;
  INSERT INTO property.pool_inspection
    (inspection_number, pool_id, reason, inspected_on, issued_by, officer_name, owner_name,
     present_name, outcome, significant_risk, notice_given_at, rectify_by, detail)
  VALUES (meta.next_sequence_value('POOL_INSPECTION_NUMBER'), pool, 'complaint', current_date - 20,
     'council', 'Demonstration data', 'Demonstration Owner', 'The owner', 'not_complied', true,
     now() - interval '20 days', current_date + 22,
     'Inspected following a written complaint. A notice of non-compliance was given on the day, and because one '
     || 'matter is a significant risk the owner was told in person as well.')
  RETURNING id INTO insp;
  INSERT INTO property.pool_defect
    (inspection_id, area, what_does_not_comply, steps_required, is_significant, rectify_by)
  VALUES
    (insp, 'gate',
     'The gate does not self-latch when released from a position 150 mm from the closed position.',
     'Adjust or replace the latch and hinges so the gate self-closes and self-latches from every start position, and '
     || 'keep the gate closed at all times in the meantime.', true, current_date + 22),
    (insp, 'climbable',
     'A pot plant stand and a stack of pavers are within 300 mm of the outside of the barrier and are climbable.',
     'Remove the stand and the pavers from the non-climbable zone outside the barrier.', false, current_date + 22);
  INSERT INTO property.pool_event (pool_id, kind, detail, officer_name) VALUES
    (pool, 'registered', 'Pool added to the register.', 'Demonstration data'),
    (pool, 'inspected',
     'Complaint inspection: did not comply, with a SIGNIFICANT RISK recorded. No certificate of compliance was '
     || 'issued, because a certificate can only follow a compliant inspection.', 'Demonstration data');

  -- (e) A building that lodges on time.
  INSERT INTO property.fire_safety_building
    (building_number, name, property_id, address_text, customer_id, owner_name, managing_agent,
     building_class, schedule_source, schedule_reference, schedule_dated, status, statement_due_on)
  VALUES (meta.next_sequence_value('FIRE_BUILDING_NUMBER'), 'The Beardy Street Arcade', p1,
     (SELECT formatted_address FROM property.property WHERE id = p1), cust,
     'Demonstration Owner', 'Demonstration Strata Management', '6',
     'development_consent', 'DA-DEMO-0094', current_date - 2600, 'active', current_date + 280)
  RETURNING id INTO bldg;
  INSERT INTO property.fire_safety_measure
    (building_id, measure, standard_of_performance, is_critical, supplementary_months, seq)
  VALUES
    (bldg, 'Automatic fire detection and alarm system',
     'AS 1670.1 as in force at the date of the development consent, and the Building Code of Australia provision the '
     || 'consent relied on.', true, 6, 10),
    (bldg, 'Emergency lighting', 'AS 2293.1, to the illumination levels in the consent.', false, NULL, 20),
    (bldg, 'Exit signs', 'AS 2293.1.', false, NULL, 30),
    (bldg, 'Fire doors', 'AS 1905.1, self-closing and latching.', true, NULL, 40),
    (bldg, 'Fire hydrant system', 'AS 2419.1, at the flow and pressure in the consent.', true, NULL, 50),
    (bldg, 'Portable fire extinguishers', 'AS 2444, of the types and locations in the consent.', false, NULL, 60),
    (bldg, 'Required exit doors and paths of travel',
     'Kept available and unobstructed, to the dimensions in the consent.', false, NULL, 70);
  INSERT INTO property.fire_safety_statement
    (statement_number, building_id, kind, statement_date, assessed_from, assessed_to,
     practitioner_name, practitioner_accreditation, practitioner_scheme, signed_by_name,
     signed_capacity, received_at, received_how, received_by_name, frnsw_copy_confirmed,
     frnsw_reference, displayed_confirmed, accepted_at, accepted_by_name, covers_to, detail)
  VALUES (meta.next_sequence_value('FIRE_STATEMENT_NUMBER'), bldg, 'annual', current_date - 85,
     current_date - 110, current_date - 90, 'Demonstration Practitioner',
     'Demonstration accreditation number', 'Fire Protection Accreditation Scheme',
     'Demonstration Strata Management', 'agent', now() - interval '84 days', 'email',
     'Demonstration data', true, 'FRNSW-DEMO-77311', true, now() - interval '80 days',
     'Demonstration data', current_date + 280,
     'Every essential measure on the schedule assessed and certified. The practitioner who assessed the measures is '
     || 'not the person who signed the statement, which is the way round it has to be.')
  RETURNING id INTO insp;
  INSERT INTO property.fire_safety_event (building_id, kind, detail, officer_name) VALUES
    (bldg, 'registered', 'Building added to the fire safety register from its development consent.', 'Demonstration data'),
    (bldg, 'statement',
     'Annual fire safety statement received and accepted. The next one is due twelve months from the date on the '
     || 'statement, not from a calendar date and not from the consent.', 'Demonstration data');

  -- (f) THE ONE WORTH HAVING. A schedule dated three years ago and not one
  --     statement ever lodged.
  INSERT INTO property.fire_safety_building
    (building_number, name, property_id, address_text, owner_name, managing_agent,
     building_class, schedule_source, schedule_reference, schedule_dated, status, statement_due_on)
  VALUES (meta.next_sequence_value('FIRE_BUILDING_NUMBER'), 'The Rusden Street Warehouse Conversion', p3,
     (SELECT formatted_address FROM property.property WHERE id = p3),
     'Demonstration Owner', NULL, '2',
     'construction_certificate', 'CC-DEMO-0231', current_date - 1460, 'active', current_date - 1095)
  RETURNING id INTO bldg;
  INSERT INTO property.fire_safety_measure
    (building_id, measure, standard_of_performance, is_critical, supplementary_months, seq)
  VALUES
    (bldg, 'Automatic fire suppression system',
     'AS 2118.1 as in force at the date of the construction certificate.', true, 3, 10),
    (bldg, 'Automatic fire detection and alarm system', 'AS 1670.1.', true, 6, 20),
    (bldg, 'Emergency lighting', 'AS 2293.1.', false, NULL, 30),
    (bldg, 'Fire hose reels', 'AS 2441.', false, NULL, 40),
    (bldg, 'Smoke alarms', 'AS 3786, interconnected.', true, NULL, 50);
  INSERT INTO property.fire_safety_event (building_id, kind, detail, officer_name) VALUES
    (bldg, 'registered',
     'Building added to the fire safety register from its construction certificate. NOT ONE STATEMENT HAS EVER BEEN '
     || 'LODGED, and because the due date is counted from the schedule rather than from a calendar year this building '
     || 'shows as three years overdue rather than one. Two of its measures are critical and carry supplementary '
     || 'intervals, so it owes supplementary statements as well.', 'Demonstration data');
END $$;
-- @demo-end
