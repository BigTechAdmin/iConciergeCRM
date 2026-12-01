-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0149_register_demo.sql — three registers an evaluator can actually work in.
--
-- 0148 ships only the records classification placeholders, because a cemetery is
-- real ground with a council's own numbering on it and nothing about it can be
-- guessed. This file builds one small cemetery, four leases and licences, and
-- five legal documents, chosen so that every control in the module has something
-- to bite on.
--
-- ===================== WHAT EACH PIECE IS HERE TO SHOW ======================
--
-- THE CEMETERY has two sections and twenty-four plots: a lawn section with
-- single graves and a niche wall. Among them are a plot with a right of burial
-- granted and nothing in the ground (status reserved, by trigger), a double
-- grave with one interment and one place left (occupied), a double grave with
-- both places used (full), a plot taken out of use because the ground will not
-- take a grave (unavailable), and a plot whose right was TRANSFERRED in 2019, so
-- the chain of holders is readable.
--
-- NO STATUS IS WRITTEN BY HAND anywhere in this file. Every plot's status,
-- interment count and right count is whatever the trigger in migration 0305
-- computes from the rights and the interments below. That is the one thing the
-- cemetery register is about, and a seed that typed the answers in would be
-- asserting the behaviour rather than demonstrating it.
--
-- A RENEWABLE RIGHT EXPIRING IN FOUR MONTHS, so the dashboard and the reminder
-- watch have something real to name. Councils that granted renewable interment
-- rights after 2013 have exactly this coming.
--
-- THE LEASES are the four shapes a council actually has: a hall leased to a
-- community group on COMMUNITY LAND with the public notice recorded, a kiosk
-- leased commercially with a CPI review due and an insurance certificate that
-- EXPIRED LAST MONTH, a grazing licence with an option the lessee has to exercise
-- within sixty days, and a telecommunications lease in holdover because nobody
-- gave notice, which is the failure the notice date watch exists to prevent.
--
-- EVERY CHARGE CARRIES `invoiced_to`, set to the end of the last full quarter,
-- which is what a council converting mid-year actually has. So the invoice
-- generator finds exactly one period due per lease rather than billing each
-- tenant from the start of their lease, and an evaluator can press it and see
-- the right answer. The grazing licence is left with NOTHING invoiced, so the
-- generator can be seen picking a charge up from its effective date too.
--
-- NO AR INVOICE IS SEEDED. Raising one is the thing to demonstrate, and a seeded
-- invoice with no lease_invoice row behind it would make the generator offer a
-- period that was already billed.
--
-- THE LEGAL DOCUMENTS include a deed SUPERSEDED by a deed of variation, so the
-- version chain has two links in it and "what was the agreement in March" has an
-- answer; a land title whose paper original the council holds and CANNOT SAY
-- WHERE, which is the finding on the legal dashboard that costs a council real
-- money; a court order marked confidential; and an expired memorandum of
-- understanding sitting in the archive queue with the records officer not yet
-- told, so the notice can be sent.
-- =============================================================================

-- --- 1. The cemetery, its sections and its plots ---------------------------
INSERT INTO property.cemetery (code, name, address, description, historic_register_location, sort_order)
VALUES ('GEN', 'Glenview General Cemetery', 'Cemetery Road, Glenview',
        'The council''s operating cemetery. Opened 1887.',
        'Bound registers for interments before 1994 are held in the strong room at the administration building, shelf 4.',
        10)
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.cemetery_section (cemetery_id, code, name, kind, description, sort_order)
SELECT cm.id, v.code, v.name, v.kind, v.description, v.sort_order
  FROM property.cemetery cm,
       (VALUES ('A', 'Section A, lawn', 'lawn', 'Lawn graves, no kerbing permitted. Plaque only.', 10),
               ('NW', 'Niche wall', 'niche_wall', 'Niche wall for ashes, two niches high.', 20))
         AS v(code, name, kind, description, sort_order)
 WHERE cm.code = 'GEN'
ON CONFLICT (cemetery_id, code) DO NOTHING;

-- Twenty plots in section A, numbered 001 to 020, single graves except four
-- doubles. A council setting up for real would use the plot range on the screen,
-- which is the same insert.
INSERT INTO property.cemetery_plot
  (cemetery_id, section_id, row_ref, plot_number, plot_type, capacity, is_reservable,
   unavailable_reason, latitude, longitude)
SELECT cm.id, s.id, '1', lpad(n::text, 3, '0'),
       CASE WHEN n IN (4, 5, 11, 12) THEN 'double' ELSE 'single' END,
       CASE WHEN n IN (4, 5, 11, 12) THEN 2 ELSE 1 END,
       /* Plot 017 is a service corridor and will not take a grave. The trigger
          turns that into an 'unavailable' status, which no screen can overrule
          while the ground is marked this way. */
       n <> 17,
       CASE WHEN n = 17 THEN 'Sewer main runs under this row. Surveyed 2021 and will not take a grave.' END,
       -31.9540 + (n * 0.00002), 151.7120 + (n * 0.00003)
  FROM property.cemetery cm
  JOIN property.cemetery_section s ON s.cemetery_id = cm.id AND s.code = 'A',
       generate_series(1, 20) AS n
 WHERE cm.code = 'GEN'
ON CONFLICT (cemetery_id, section_id, row_ref, plot_number) DO NOTHING;

-- Four niches in the wall.
INSERT INTO property.cemetery_plot
  (cemetery_id, section_id, row_ref, plot_number, plot_type, capacity, is_reservable)
SELECT cm.id, s.id, 'U', lpad(n::text, 3, '0'), 'niche', 1, true
  FROM property.cemetery cm
  JOIN property.cemetery_section s ON s.cemetery_id = cm.id AND s.code = 'NW',
       generate_series(1, 4) AS n
 WHERE cm.code = 'GEN'
ON CONFLICT (cemetery_id, section_id, row_ref, plot_number) DO NOTHING;

-- --- 2. Rights of burial ---------------------------------------------------
/* A perpetual right granted in 1996 and exercised; a perpetual right granted in
   2022 with nothing in the ground; a renewable twenty-five year right granted in
   2001 and expiring in four months, which is what the reminder watches; and a
   right granted in 1998 and TRANSFERRED in 2019, so the chain reads. */
INSERT INTO property.cemetery_right
  (plot_id, reference, holder_name, holder_contact, holder_address, granted_date,
   term_years, expires_on, state, fee_amount, note)
SELECT p.id, v.reference, v.holder_name, v.holder_contact, v.holder_address,
       v.granted_date::date, v.term_years, v.expires_on::date, v.state, v.fee, v.note
  FROM property.cemetery cm
  JOIN property.cemetery_section s ON s.cemetery_id = cm.id AND s.code = 'A'
  JOIN property.cemetery_plot p ON p.section_id = s.id,
       (VALUES
         ('ROB00001', '004', 'Margaret Ellen Fitzgibbon', '02 4998 2211', '14 Carter Street, Glenview',
          '1996-03-18', NULL, NULL, 'exercised', 420,
          'Double grave. Brought across from the bound register at cutover.'),
         ('ROB00002', '008', 'Trevor John Nankivell', '0427 118 904', '3 Hilltop Road, Glenview',
          '2022-09-02', NULL, NULL, 'current', 1890,
          'Perpetual right. Nothing interred. The plot reads as reserved.'),
         ('ROB00003', '009', 'Anna Lucia Battaglia', '02 4998 7745', '77 Mill Lane, Glenview',
          '2001-11-05', 25, NULL, 'current', 610,
          'Renewable twenty-five year interment right. The expiry below is computed from the term.'),
         ('ROB00004', '011', 'Beryl Doreen Hampshire', NULL, '2 Station Street, Glenview',
          '1998-06-24', NULL, NULL, 'transferred', 380,
          'Transferred to her son in 2019. See the right that follows it.')
       ) AS v(reference, plot_no, holder_name, holder_contact, holder_address,
              granted_date, term_years, expires_on, state, fee, note)
 WHERE cm.code = 'GEN' AND p.plot_number = v.plot_no AND p.row_ref = '1'
ON CONFLICT (reference) DO NOTHING;

/* The expiry is computed rather than typed, so it is always four months out
   whenever this seed is loaded and the dashboard always has something on it. */
UPDATE property.cemetery_right
   SET expires_on = (current_date + interval '4 months')::date
 WHERE reference = 'ROB00003';

-- The right the transferred one went to, and the link back.
INSERT INTO property.cemetery_right
  (plot_id, reference, holder_name, holder_contact, holder_address, granted_date,
   state, fee_amount, note)
SELECT r.plot_id, 'ROB00005', 'Keith Alan Hampshire', '0413 882 067',
       '2 Station Street, Glenview', '2019-04-11'::date, 'exercised', 0,
       'Transferred from ROB00004 on his mother''s death. The term and the expiry follow the right, not the holder.'
  FROM property.cemetery_right r WHERE r.reference = 'ROB00004'
ON CONFLICT (reference) DO NOTHING;

UPDATE property.cemetery_right old
   SET transferred_to_right_id = nw.id,
       transferred_at = '2019-04-11 00:00:00+10',
       transfer_note = 'Transferred to the holder''s son on production of probate.'
  FROM property.cemetery_right nw
 WHERE old.reference = 'ROB00004' AND nw.reference = 'ROB00005'
   AND old.transferred_to_right_id IS NULL;

-- --- 3. Interments ---------------------------------------------------------
/* Three burials and one ashes interment. No cause of death is seeded: it is the
   most sensitive column in the product and a demonstration does not need one to
   demonstrate the permission that withholds it, which answers "a cause is
   recorded" or "no cause is recorded" either way. */
INSERT INTO property.cemetery_interment
  (plot_id, right_id, reference, kind, deceased_name, date_of_death, age_at_death,
   date_of_interment, depth_metres, funeral_director, officiant, denomination,
   applicant_name, applicant_contact, bdm_reference, fee_amount, note)
SELECT p.id, r.id, v.reference, v.kind, v.deceased_name, v.dod::date, v.age,
       v.doi::date, v.depth, v.director, v.officiant, v.denomination,
       v.applicant, v.applicant_contact, v.bdm, v.fee, v.note
  FROM property.cemetery cm
  JOIN property.cemetery_section s ON s.cemetery_id = cm.id AND s.code = 'A'
  JOIN property.cemetery_plot p ON p.section_id = s.id,
       (VALUES
         ('INT00001', '004', 'ROB00001', 'burial', 'Raymond Charles Fitzgibbon',
          '2004-02-11', '78 years', '2004-02-17', 2.4, 'Glenview Funerals',
          'Rev. P. Hollis', 'Anglican', 'Margaret Ellen Fitzgibbon', '02 4998 2211',
          'BDM 2004/004118', 540, 'First interment in the double grave. One place remains.'),
         ('INT00002', '011', 'ROB00005', 'burial', 'Beryl Doreen Hampshire',
          '2019-03-28', '91 years', '2019-04-11', 2.4, 'Glenview Funerals',
          'Rev. P. Hollis', 'Anglican', 'Keith Alan Hampshire', '0413 882 067',
          'BDM 2019/018822', 1240, 'Interred in the grave she held the right over. The right transferred to her son on the same day.'),
         ('INT00003', '011', 'ROB00005', 'burial', 'Raymond Keith Hampshire',
          '2023-08-02', '66 years', '2023-08-09', 1.5, 'Northside Funeral Services',
          NULL, NULL, 'Keith Alan Hampshire', '0413 882 067',
          'BDM 2023/061204', 1420, 'Second interment. The grave is now full, which the trigger computes rather than anybody typing.'),
         ('INT00004', '002', NULL, 'burial', 'Sylvia Joan Prendergast',
          '2021-12-19', '84 years', '2022-01-07', 2.4, 'Glenview Funerals',
          NULL, 'Uniting', 'Dianne Prendergast', '02 4998 3390',
          'BDM 2021/091876', 1180, 'No right of burial was ever granted over this plot: the family bought the grave at the funeral. That is ordinary and the register records it as it happened.')
       ) AS v(reference, plot_no, right_ref, kind, deceased_name, dod, age, doi, depth,
              director, officiant, denomination, applicant, applicant_contact, bdm, fee, note)
  LEFT JOIN property.cemetery_right r ON r.reference = v.right_ref
 WHERE cm.code = 'GEN' AND p.plot_number = v.plot_no AND p.row_ref = '1'
ON CONFLICT (reference) DO NOTHING;

-- An ashes interment in the niche wall.
INSERT INTO property.cemetery_interment
  (plot_id, reference, kind, deceased_name, date_of_death, age_at_death,
   date_of_interment, funeral_director, applicant_name, fee_amount, note)
SELECT p.id, 'INT00005', 'ashes_interment', 'Dorothy May Ferrier',
       '2023-05-14'::date, '88 years', '2023-06-03'::date, 'Glenview Funerals',
       'Alan Ferrier', 240, 'Niche U001. A niche takes one interment.'
  FROM property.cemetery cm
  JOIN property.cemetery_section s ON s.cemetery_id = cm.id AND s.code = 'NW'
  JOIN property.cemetery_plot p ON p.section_id = s.id AND p.plot_number = '001'
 WHERE cm.code = 'GEN'
ON CONFLICT (reference) DO NOTHING;

-- --- 4. Memorials ----------------------------------------------------------
INSERT INTO property.cemetery_memorial
  (plot_id, interment_id, kind, inscription, material, mason, applied_date,
   installed_date, last_inspected, condition, note)
SELECT i.plot_id, i.id, v.kind, v.inscription, v.material, v.mason,
       v.applied::date, v.installed::date, v.inspected::date, v.condition, v.note
  FROM property.cemetery_interment i,
       (VALUES
         ('INT00001', 'plaque', 'RAYMOND CHARLES FITZGIBBON 1926 to 2004. Loved husband of Margaret.',
          'Bronze on granite', 'Hunter Monumental Masons', '2004-05-02', '2004-06-18',
          '2015-09-14', 'Lettering worn, plaque secure',
          'Last inspected in 2015, so the three year inspection is overdue and the dashboard says so.'),
         ('INT00002', 'headstone', 'BERYL DOREEN HAMPSHIRE 1928 to 2019, and RAYMOND KEITH HAMPSHIRE 1957 to 2023.',
          'Granite', 'Hunter Monumental Masons', '2019-07-01', '2019-10-22',
          NULL, NULL,
          'Never inspected, which reads the same way on the dashboard as an inspection long overdue, and should.'),
         ('INT00005', 'niche_plaque', 'DOROTHY MAY FERRIER 1935 to 2023.',
          'Bronze', 'Coastal Plaques', '2023-06-10', '2023-07-14', '2023-07-14', 'New', NULL)
       ) AS v(ref, kind, inscription, material, mason, applied, installed, inspected, condition, note)
 WHERE i.reference = v.ref
   AND NOT EXISTS (SELECT 1 FROM property.cemetery_memorial m WHERE m.interment_id = i.id);

/* A memorial APPLIED FOR AND NOT YET APPROVED, so the approval step has
   something waiting on it. */
INSERT INTO property.cemetery_memorial
  (plot_id, interment_id, kind, inscription, material, mason, applied_date, note)
SELECT i.plot_id, i.id, 'headstone',
       'SYLVIA JOAN PRENDERGAST 1937 to 2021. At rest.',
       'Granite', 'Northside Memorials', (current_date - interval '24 days')::date,
       'Applied for and not yet approved. Section A is lawn graves, plaque only, so the application as submitted does not comply with the section and needs a decision rather than a tick.'
  FROM property.cemetery_interment i
 WHERE i.reference = 'INT00004'
   AND NOT EXISTS (SELECT 1 FROM property.cemetery_memorial m WHERE m.interment_id = i.id);

-- --- 5. Leases and licences ------------------------------------------------
INSERT INTO property.lease_agreement
  (reference, kind, title, lessee_name, lessee_contact, premises, permitted_use,
   is_community_land, public_notice_date, start_date, end_date, state, notice_days,
   notice_due_date, review_kind, review_percent, review_month, next_review_date,
   bond_amount, bond_held, notes)
VALUES
  ('L00001', 'lease', 'Glenview Memorial Hall',
   'Glenview and District Historical Society Incorporated', 'secretary@glenviewhistory.org.au',
   'Glenview Memorial Hall, 22 Station Street, Glenview',
   'Meetings, archive storage and a monthly public open day.',
   true, (current_date - interval '3 years 2 months')::date,
   (current_date - interval '3 years')::date, (current_date + interval '2 years')::date,
   'current', 90, NULL, 'cpi', NULL, 7, (current_date + interval '5 months')::date,
   NULL, false,
   'Community land. Public notice was given before the lease was granted, which is what section 47A requires. The term is under five years so the Minister''s consent was not needed.'),

  ('L00002', 'lease', 'Riverside Reserve kiosk',
   'Two Rivers Catering Pty Ltd', 'accounts@tworiverscatering.com.au',
   'Kiosk building, Riverside Reserve, Wharf Road',
   'Food and drink sales, seven days.',
   false, NULL, (current_date - interval '4 years')::date,
   (current_date + interval '1 year')::date, 'current', 60, NULL,
   'cpi', NULL, 7, (current_date + interval '20 days')::date, 4400, true,
   'Commercial lease. The CPI review falls due in three weeks, so the review screen has something to compute.'),

  ('L00003', 'licence', 'Grazing licence, Lot 14 Crown Road',
   'R. and J. Ambrose', '0428 770 331',
   'Lot 14 DP 755266, Crown Road, Glenview. Approximately 36 hectares.',
   'Grazing of cattle. No cultivation, no structures.',
   false, NULL, (current_date - interval '11 months')::date,
   (current_date + interval '1 month')::date, 'current', 30, NULL,
   'fixed_percent', 3.0, 7, (current_date + interval '1 month')::date, NULL, false,
   'A licence, not a lease: no exclusive possession. The option below has to be exercised within sixty days or the licensee loses it.'),

  ('L00004', 'lease', 'Telecommunications facility, Hilltop Reservoir',
   'Austral Towers Infrastructure Pty Ltd', 'property@australtowers.com.au',
   'Compound and tower, Hilltop Reservoir, Hilltop Road',
   'Telecommunications facility and access.',
   false, NULL, (current_date - interval '11 years')::date,
   (current_date - interval '1 year')::date, 'holdover', 180, NULL,
   'fixed_percent', 3.5, 7, (current_date + interval '3 months')::date, NULL, false,
   'IN HOLDOVER, which is the failure the notice date watch exists to prevent: the lease ran out a year ago, nobody gave the hundred and eighty days notice either way, and the council is now holding over on the old rent while it cannot go to market.')
ON CONFLICT (reference) DO NOTHING;

/* WHO THE RENT IS INVOICED TO. Matched by name against the sundry debtor
   register rather than inserted, because a debtor is a finance record with its
   own number, terms and category, and a lease seed has no business creating
   one. The community hall is left WITHOUT a debtor on purpose: it is the case
   the invoice generator has to report rather than skip quietly, and a council
   with a peppercorn tenancy nobody ever set up to be invoiced is the ordinary
   way that happens. */
UPDATE property.lease_agreement l
   SET debtor_id = d.id
  FROM property.ar_debtor d
 WHERE l.debtor_id IS NULL
   AND ((l.reference = 'L00002' AND d.name = 'Beardy Holdings Pty Ltd')
     OR (l.reference = 'L00003' AND d.name = 'Kellerton Cricket Club')
     OR (l.reference = 'L00004' AND d.name = 'NSW Department of Planning'));

/* The notice due date is DERIVED, here as well as on the screen, so the seed
   cannot disagree with what the product computes. */
UPDATE property.lease_agreement
   SET notice_due_date = (end_date - (notice_days || ' days')::interval)::date
 WHERE reference IN ('L00001','L00002','L00003','L00004')
   AND end_date IS NOT NULL AND notice_days IS NOT NULL;

-- The option the licensee has to exercise.
INSERT INTO property.lease_option (lease_id, option_no, years, exercise_by, new_end_date, state, note)
SELECT l.id, 1, 1, (current_date + interval '11 days')::date,
       (l.end_date + interval '1 year')::date, 'available',
       'One further year. The licensee has to write by the date above, and the dashboard counts down to it.'
  FROM property.lease_agreement l WHERE l.reference = 'L00003'
ON CONFLICT (lease_id, option_no) DO NOTHING;

INSERT INTO property.lease_option (lease_id, option_no, years, exercise_by, state, exercised_at, note)
SELECT l.id, 1, 5, (current_date - interval '6 years')::date, 'exercised',
       (current_date - interval '6 years 1 month')::date,
       'The first five year option was taken. The second was never recorded, which is how the lease ran out without anybody noticing.'
  FROM property.lease_agreement l WHERE l.reference = 'L00004'
ON CONFLICT (lease_id, option_no) DO NOTHING;

-- --- 6. The rent schedules -------------------------------------------------
/* EVERY CHARGE CARRIES `invoiced_to`, set to the end of the last full quarter,
   because that is what a council converting mid-year actually has. The
   generator therefore finds one period due per lease rather than billing each
   tenant from the start of their lease. The grazing licence is left with nothing
   invoiced on purpose, so the generator can be seen picking a charge up from its
   effective date as well. */
INSERT INTO property.lease_charge
  (lease_id, charge_kind, description, amount, frequency, is_taxable, effective_from,
   invoiced_to, is_active, note)
SELECT l.id, v.kind, v.description, v.amount, v.frequency, v.taxable,
       /* The effective date is the lease's own start, and what has already been
          invoiced is set by the UPDATE below. Both are NULL in the VALUES above
          because neither is the seed's own fact: they are the lease's. */
       COALESCE(v.effective_from::date, l.start_date, current_date),
       v.invoiced_to::date, true, v.note
  FROM property.lease_agreement l,
       (VALUES
         ('L00001', 'rent', 'Peppercorn rent, community lease', 1.00, 'annual', false,
          NULL, NULL, 'A peppercorn rent is a real charge and is invoiced, because an unpaid peppercorn is how a council discovers it has no lease at all.'),
         ('L00002', 'rent', 'Kiosk rent', 1850.00, 'monthly', true, NULL, NULL, NULL),
         ('L00002', 'outgoings', 'Water and electricity recovery', 380.00, 'quarterly', true, NULL, NULL,
          'Recovered at cost on the quarter. The lease allows it and the tenant pays it with the rent.'),
         ('L00003', 'rent', 'Grazing licence fee', 2640.00, 'annual', true, NULL, NULL,
          'NOTHING INVOICED YET. The generator picks this up from its effective date, which is how a lease loaded at cutover with no billing history behaves.'),
         ('L00004', 'rent', 'Telecommunications site rent', 5800.00, 'quarterly', true, NULL, NULL, NULL)
       ) AS v(ref, kind, description, amount, frequency, taxable, effective_from, invoiced_to, note)
 WHERE l.reference = v.ref
   AND NOT EXISTS (SELECT 1 FROM property.lease_charge ch
                    WHERE ch.lease_id = l.id AND ch.charge_kind = v.kind
                      AND ch.description IS NOT DISTINCT FROM v.description);

-- The effective date is the lease's own start, and what has been invoiced is the
-- end of the last full quarter, except on the grazing licence.
UPDATE property.lease_charge ch
   SET effective_from = l.start_date,
       invoiced_to = CASE WHEN l.reference = 'L00003' THEN NULL
                          ELSE (date_trunc('quarter', current_date) - interval '1 day')::date END
  FROM property.lease_agreement l
 WHERE ch.lease_id = l.id AND l.reference IN ('L00001','L00002','L00003','L00004');

-- --- 7. The obligations ----------------------------------------------------
INSERT INTO property.lease_obligation
  (lease_id, kind, name, detail, responsible, due_date, recurs_months, notice_days,
   evidence_reference, evidence_expiry, satisfied_at, note)
SELECT l.id, v.kind, v.name, v.detail, v.responsible, v.due::date, v.recurs,
       v.notice, v.evidence, v.expiry::date,
       CASE WHEN v.satisfied THEN now() - interval '40 days' END, v.note
  FROM property.lease_agreement l,
       (VALUES
         ('L00001', 'insurance', 'Public liability certificate of currency',
          'Twenty million dollars public liability, the council named as an interested party.',
          'lessee', NULL, 12, 30, 'CoC 2024-118044', NULL, true,
          'Produced and accepted. Because it recurs, satisfying it sets the next due date rather than ending it, which is how a tenant who produced a certificate once and never again gets found.'),
         ('L00002', 'insurance', 'Public liability certificate of currency',
          'Twenty million dollars public liability, the council named as an interested party.',
          'lessee', NULL, 12, 30, 'CoC 2023-887120', NULL, false,
          'THE CERTIFICATE EXPIRED LAST MONTH. This is the case the obligation register exists for: a commercial tenant trading on council land with no current public liability cover, and nothing about the lease itself says so.'),
         ('L00002', 'inspection', 'Annual condition inspection',
          'Joint inspection of the kiosk building and the grease trap.',
          'both', NULL, 12, 14, NULL, NULL, false, NULL),
         ('L00003', 'maintenance', 'Boundary fencing maintained stock proof',
          'The licensee maintains the boundary fencing in a stock proof condition for the term.',
          'lessee', NULL, NULL, NULL, NULL, NULL, false,
          'A one-off obligation for the term rather than a recurring one, so satisfying it ends it.'),
         ('L00004', 'certificate', 'Electromagnetic energy compliance report',
          'ARPANSA compliance report for the facility, as required by the lease.',
          'lessee', NULL, 24, 60, 'EME 2022-4471', NULL, false, NULL)
       ) AS v(ref, kind, name, detail, responsible, due, recurs, notice, evidence, expiry, satisfied, note)
 WHERE l.reference = v.ref
   AND NOT EXISTS (SELECT 1 FROM property.lease_obligation o
                    WHERE o.lease_id = l.id AND o.name = v.name);

/* The dates are computed rather than typed, so the dashboard and the watches
   always have something real on them whenever this seed is loaded. */
UPDATE property.lease_obligation o
   SET due_date = (current_date + interval '11 months')::date,
       evidence_expiry = (current_date + interval '11 months')::date
  FROM property.lease_agreement l
 WHERE o.lease_id = l.id AND l.reference = 'L00001' AND o.kind = 'insurance';

UPDATE property.lease_obligation o
   SET due_date = (current_date - interval '1 month')::date,
       evidence_expiry = (current_date - interval '1 month')::date
  FROM property.lease_agreement l
 WHERE o.lease_id = l.id AND l.reference = 'L00002' AND o.kind = 'insurance';

UPDATE property.lease_obligation o
   SET due_date = (current_date + interval '18 days')::date
  FROM property.lease_agreement l
 WHERE o.lease_id = l.id AND l.reference = 'L00002' AND o.kind = 'inspection';

UPDATE property.lease_obligation o
   SET due_date = (current_date + interval '4 months')::date,
       evidence_expiry = (current_date + interval '7 months')::date
  FROM property.lease_agreement l
 WHERE o.lease_id = l.id AND l.reference = 'L00004';

-- --- 8. The legal document register ---------------------------------------
INSERT INTO property.legal_document
  (reference, category, title, description, parties, executed_date, commenced_date,
   action_date, action_detail, expiry_date, notice_days, original_held,
   physical_location, custodian, version_no, state, is_confidential, notes)
VALUES
  ('LD00001', 'deed', 'Deed of agreement, Riverside Reserve kiosk fit out',
   'Deed under which the lessee carried out the kiosk fit out and the council agreed to a rent abatement over the first two years.',
   'Glenview Shire Council and Two Rivers Catering Pty Ltd',
   (current_date - interval '4 years')::date, (current_date - interval '4 years')::date,
   NULL, NULL, NULL, NULL, true,
   'Strong room, administration building, deed box 3.', 'Manager Governance', 1, 'superseded', false,
   'SUPERSEDED by the deed of variation that follows it. The deed itself is not edited and is not destroyed: somebody relied on it as it was.'),

  ('LD00002', 'deed', 'Deed of variation, Riverside Reserve kiosk fit out',
   'Varies the abatement in LD00001 to run over three years rather than two, following the works overrun.',
   'Glenview Shire Council and Two Rivers Catering Pty Ltd',
   (current_date - interval '2 years 9 months')::date, (current_date - interval '2 years 9 months')::date,
   NULL, NULL, NULL, NULL, true,
   'Strong room, administration building, deed box 3.', 'Manager Governance', 2, 'current', false,
   'Version 2 of the agreement. The chain reads from either end, so "what was the agreement in March" has an answer.'),

  ('LD00003', 'land_title', 'Certificate of title, Lot 14 DP 755266',
   'Paper certificate of title for the Crown Road grazing land.',
   'Glenview Shire Council', NULL, NULL, NULL, NULL, NULL, NULL, true,
   NULL, NULL, 1, 'current', false,
   'THE COUNCIL SAYS IT HOLDS THE ORIGINAL AND CANNOT SAY WHERE. This is the finding on the legal dashboard that costs a council real money: a scanned title is not the instrument, and nobody discovers the gap until there is a dealing to lodge.'),

  ('LD00004', 'court_order', 'Local Court order, unpaid rates, 19 Mill Lane',
   'Order for possession and costs following unpaid rates proceedings.',
   'Glenview Shire Council and the former ratepayer',
   (current_date - interval '14 months')::date, NULL,
   NULL, NULL, NULL, NULL, true,
   'Strong room, administration building, legal file 2024-11.', 'Manager Governance', 1, 'current', true,
   'Marked confidential on the record, and the whole register is readable only by a user holding registers.legal. A court order about a named person is not material every officer who can look up a grave should read.'),

  ('LD00005', 'memorandum', 'Memorandum of understanding, regional library resource sharing',
   'Resource sharing and reciprocal borrowing across the three councils of the region.',
   'Glenview Shire Council, Coast Shire Council and Hilltop Council',
   (current_date - interval '7 years')::date, (current_date - interval '7 years')::date,
   NULL, NULL, (current_date - interval '2 years')::date, NULL, true,
   'Strong room, administration building, agreements box 1.', 'Manager Library Services', 1, 'expired', false,
   'Expired two years ago. Marked ready for the business classification scheme and the records officer has NOT yet been told, so the archive notice can be sent from the register screen.')
ON CONFLICT (reference) DO NOTHING;

-- The version chain, both ways.
UPDATE property.legal_document d
   SET supersedes_id = old.id
  FROM property.legal_document old
 WHERE d.reference = 'LD00002' AND old.reference = 'LD00001' AND d.supersedes_id IS NULL;

UPDATE property.legal_document old
   SET superseded_by = nw.id
  FROM property.legal_document nw
 WHERE old.reference = 'LD00001' AND nw.reference = 'LD00002' AND old.superseded_by IS NULL;

-- The action date on the kiosk deed, computed so it is always live.
UPDATE property.legal_document
   SET action_date = (current_date + interval '22 days')::date,
       action_detail = 'The rent abatement ends. The rent reverts to the lease rate and the charge on L00002 has to be checked against it.'
 WHERE reference = 'LD00002' AND action_date IS NULL;

-- The expired memorandum, waiting in the archive queue with nobody told.
UPDATE property.legal_document
   SET archive_ready_at = now() - interval '9 days', state = 'archived'
 WHERE reference = 'LD00005' AND archive_ready_at IS NULL;

-- The lease and the deed know about each other.
UPDATE property.legal_document d
   SET lease_id = l.id
  FROM property.lease_agreement l
 WHERE d.reference IN ('LD00001','LD00002') AND l.reference = 'L00002' AND d.lease_id IS NULL;

UPDATE property.legal_document d
   SET lease_id = l.id
  FROM property.lease_agreement l
 WHERE d.reference = 'LD00003' AND l.reference = 'L00003' AND d.lease_id IS NULL;

-- --- 8b. THE COUNTERS, PUSHED PAST WHAT THIS FILE USED --------------------
/* THE DEFECT THIS PREVENTS, found by the suite rather than by reading. Every
   reference above is written by hand, because a demo register has to have the
   same shape as a council's converted one: ROB00001, INT00003, L00002, LD00005.
   The generators, meanwhile, still start at 1. So the first right of burial an
   evaluator granted on the screen was issued ROB00001, which already existed,
   and the save failed on a unique constraint.
   That is EXACTLY the collision the go-live checklist's number register exists
   to catch, and meta.advance_sequence_past is the one mechanism in this product
   for fixing it: it reads the highest number actually in use and pushes the
   counter past it. A council loading its own cemetery through the migration
   wizard gets the same treatment from the same function. */
SELECT meta.advance_sequence_past('CEMETERY_RIGHT_NUMBER', r.reference)
  FROM property.cemetery_right r ORDER BY r.reference;
SELECT meta.advance_sequence_past('INTERMENT_NUMBER', i.reference)
  FROM property.cemetery_interment i ORDER BY i.reference;
SELECT meta.advance_sequence_past('LEASE_NUMBER', l.reference)
  FROM property.lease_agreement l ORDER BY l.reference;
SELECT meta.advance_sequence_past('LEGAL_DOCUMENT_NUMBER', d.reference)
  FROM property.legal_document d ORDER BY d.reference;

-- --- 9. The settings, minus the two accounts -------------------------------
/* The revenue accounts are left NULL, which is the rule for every module in
   this product: an account that arrives in a seed is a decision nobody made, and
   the invoice routes refuse with a sentence naming the screen rather than
   posting somewhere plausible. The notice days and the records officer address
   are the council's own and are set here so the dashboards have a window. */
/* THE RECORDS OFFICER ADDRESS IS LEFT EMPTY TOO, and that is deliberate rather
   than an omission: a seeded @council.example address is an address that
   silently delivers nowhere, and the go-live checklist already has a finding
   that catches exactly that. With it empty, the archive notice reports that
   there is nobody to tell and lists the documents on the screen anyway, which
   is the behaviour worth demonstrating. */
UPDATE property.register_settings
   SET cpi_series_note = 'Most leases here name the Australian Bureau of Statistics Consumer Price Index, All Groups, Sydney. Check the lease: the series it names is the lease''s own term and this product does not guess it.'
 WHERE id = 1 AND cpi_series_note IS NULL;
-- @demo-end
