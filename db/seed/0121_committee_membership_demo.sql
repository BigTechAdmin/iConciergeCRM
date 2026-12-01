-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0121_committee_membership_demo.sql: committees, who sits on them, and two
-- committee meetings, so migration 0269's entitlement rule has something real to
-- be demonstrated and tested against.
--
-- WHY THE WHOLE FILE IS FENCED. A committee is not reference data. Seed 0091
-- seeds the two committee MEETING TYPES a NSW council needs (CTTE and S355)
-- because every council has those; which committees a council has constituted,
-- and who it appointed to them, is a resolution of that council and nobody
-- else's. So there is no reference half of this file to keep outside the fence.
-- A clean install still records the file as applied, which is what stops this
-- demonstration data being back-filled into a live register later (see the
-- "SEED PROFILES" note in db/run.js).
--
-- WHAT IT SEEDS, AND WHAT EACH PIECE IS FOR. Every row here exists to exercise
-- one direction of the rule in migration 0269, in both of its outcomes:
--
--   WORKS   Works and Infrastructure Committee. mayor_ex_officio ON. Priya
--           Raman chairs it, with Alan Trethowan and Sandra Pilbeam. The Mayor,
--           Margaret Hale, is NOT an explicit member and reads its pack purely
--           ex officio, which is ruling 1's first half. The Deputy Mayor,
--           Douglas Finn, is not a member and does NOT read it, which is ruling
--           1's second half and the one most likely to be widened by accident.
--           Josephine Adeyemi's membership has ENDED, so the date range has
--           something to bite on in a register somebody can look at.
--
--   ARIC    Audit, Risk and Improvement Committee. mayor_ex_officio OFF, which
--           is realistic rather than contrived: the NSW guidelines constitute an
--           ARIC deliberately without the Mayor, and this is the committee that
--           proves the ex officio rule is data and not a hardcoded grant. Trevor
--           Nash chairs, with Bianca Oliveira, Ken Yorke, and Douglas Finn, so
--           the Deputy Mayor reads the one committee he actually sits on and
--           nothing else.
--
--   HALL    A section 355 committee, with no meetings of its own, so the staff
--           screen and the register have all three committee kinds in them.
--
--   MTG-00003  A PUBLISHED meeting of WORKS carrying confidential business: a
--           closed tender item, and (the case a filter written by hand tends to
--           miss) a confidential-only SECTION inside a report that is otherwise
--           public. A councillor who is not a member must see neither.
--
--   MTG-00004  A meeting of ARIC with its agenda COMPILED BUT NOT PUBLISHED, so
--           db/governancetest.js can publish it and assert that the notification
--           reached the four entitled councillors and none of the other five.
--
-- Dates are relative to CURRENT_DATE rather than typed, so the demonstration
-- never goes stale: the WORKS meeting has happened, the ARIC meeting has not.
--
-- Idempotent: the whole thing is guarded on "no committee exists yet", and it
-- stands down quietly if seed 0092's demonstration council is not there, because
-- inventing a parallel elected body would be worse than seeding nothing.
-- =============================================================================

DO $demo$
DECLARE
  v_ctte_type  uuid;  v_tmpl      uuid;  v_chain     uuid;
  v_ground_c   uuid;  v_ground_g  uuid;
  v_gov_emp    uuid;  v_dir_emp   uuid;  v_eng_emp   uuid;  v_fin_emp uuid;
  v_works      uuid;  v_aric      uuid;  v_hall      uuid;
  v_m_works    uuid;  v_m_aric    uuid;
  v_report     uuid;  v_rs        uuid;
  r            record;
BEGIN
  IF EXISTS (SELECT 1 FROM property.committee) THEN RETURN; END IF;
  -- Seed 0092's elected body and staff profiles are what this is appointed from.
  IF NOT EXISTS (SELECT 1 FROM property.councillor WHERE full_name = 'Margaret Hale') THEN RETURN; END IF;

  SELECT id INTO v_ctte_type FROM property.meeting_type WHERE code = 'CTTE';
  SELECT id INTO v_tmpl      FROM property.report_template WHERE code = 'STD';
  SELECT id INTO v_chain     FROM property.gov_approval_chain WHERE code = 'STD';
  SELECT id INTO v_ground_c  FROM property.governance_closure_ground WHERE code = '10A(2)(c)';
  SELECT id INTO v_ground_g  FROM property.governance_closure_ground WHERE code = '10A(2)(g)';
  SELECT id INTO v_gov_emp   FROM property.employee WHERE employee_number = 'E0120';
  SELECT id INTO v_dir_emp   FROM property.employee WHERE employee_number = 'E0010';
  SELECT id INTO v_eng_emp   FROM property.employee WHERE employee_number = 'E0020';
  SELECT id INTO v_fin_emp   FROM property.employee WHERE employee_number = 'E0100';
  IF v_ctte_type IS NULL OR v_tmpl IS NULL OR v_chain IS NULL OR v_gov_emp IS NULL THEN RETURN; END IF;

  -- =========================================================================
  --  1. The committees
  -- =========================================================================
  INSERT INTO property.committee (code, name, kind, mayor_ex_officio, terms_of_reference, sort_order)
  VALUES
    ('WORKS', 'Works and Infrastructure Committee', 'committee', true,
     'Considers matters relating to Council''s roads, footpaths, drainage and open space assets, '
     || 'and exercises the functions delegated to it by Council resolution of 28 September 2024.', 10),
    ('ARIC', 'Audit, Risk and Improvement Committee', 'advisory', false,
     'Constituted under section 428A of the Local Government Act 1993. Advises Council on internal audit, '
     || 'risk management, internal controls and financial reporting. In accordance with the Office of Local '
     || 'Government guidelines the Mayor is not a member of this committee, and the committee reports to '
     || 'Council rather than exercising delegated functions.', 20),
    ('HALL', 'Rusden Street Hall Committee (s 355)', 's355', true,
     'Manages the day to day operation and bookings of the Rusden Street Community Hall on Council''s behalf '
     || 'under section 355 of the Local Government Act 1993.', 30);
  SELECT id INTO v_works FROM property.committee WHERE code = 'WORKS';
  SELECT id INTO v_aric  FROM property.committee WHERE code = 'ARIC';
  SELECT id INTO v_hall  FROM property.committee WHERE code = 'HALL';

  -- =========================================================================
  --  2. The appointments
  -- =========================================================================
  -- Appointed at the first meeting after the 2024 election, which is the term
  -- start on every councillor record in seed 0092.
  INSERT INTO property.committee_member (committee_id, councillor_id, role, start_date, end_date, is_current, note)
  SELECT c.id, cr.id, v.role, DATE '2024-09-28', NULL, true, NULL
    FROM (VALUES
      ('WORKS', 'Priya Raman',      'chair'),
      ('WORKS', 'Alan Trethowan',   'deputy_chair'),
      ('WORKS', 'Sandra Pilbeam',   'member'),
      ('ARIC',  'Trevor Nash',      'chair'),
      ('ARIC',  'Bianca Oliveira',  'member'),
      ('ARIC',  'Ken Yorke',        'member'),
      -- The Deputy Mayor sits on ARIC because Council appointed him to it, not
      -- because he is the Deputy. Ruling 1: the office carries nothing.
      ('ARIC',  'Douglas Finn',     'member'),
      ('HALL',  'Bianca Oliveira',  'chair'),
      ('HALL',  'Ken Yorke',        'member')
    ) AS v(cttee, who, role)
    JOIN property.committee c  ON c.code = v.cttee
    JOIN property.councillor cr ON cr.full_name = v.who;

  -- A membership that has ENDED. Council replaced her on the committee forty
  -- days ago; she is still a serving councillor, and she can still see the
  -- meeting and its public agenda. She cannot see the closed session, and
  -- nobody had to remember to take a permission away from her.
  INSERT INTO property.committee_member (committee_id, councillor_id, role, start_date, end_date, is_current, note)
  SELECT v_works, cr.id, 'member', DATE '2024-09-28', CURRENT_DATE - 40, false,
         'Replaced on the committee by Council resolution.'
    FROM property.councillor cr WHERE cr.full_name = 'Josephine Adeyemi';

  -- =========================================================================
  --  3. The WORKS meeting: published, with confidential business
  -- =========================================================================
  INSERT INTO property.gov_meeting
    (reference, meeting_type_id, committee_id, ruleset_id, title, meeting_date, start_time, location, status,
     notice_due_by, notice_given_at, business_paper_cutoff_at, agenda_due_by, minutes_due_by,
     agenda_published_at, chair_councillor_id, quorum_required)
  SELECT 'MTG-00003', v_ctte_type, v_works, rs.id,
         'Works and Infrastructure Committee, ' || to_char(CURRENT_DATE - 5, 'FMDD FMMonth YYYY'),
         CURRENT_DATE - 5, '17:30', 'Committee Room, 135 Rusden Street', 'agenda_published',
         property.add_business_days(CURRENT_DATE - 5, -3, 'NSW'),
         (CURRENT_DATE - 13)::timestamptz,
         (property.add_business_days(CURRENT_DATE - 5, -5, 'NSW') + time '17:00')::timestamptz,
         property.add_business_days(CURRENT_DATE - 5, -3, 'NSW'),
         property.add_business_days(CURRENT_DATE - 5, 10, 'NSW'),
         (CURRENT_DATE - 10)::timestamptz,
         (SELECT id FROM property.councillor WHERE full_name = 'Priya Raman'), 3
    FROM property.governance_ruleset rs WHERE rs.jurisdiction = 'NSW';
  SELECT id INTO v_m_works FROM property.gov_meeting WHERE reference = 'MTG-00003';

  -- =========================================================================
  --  4. The ARIC meeting: compiled, NOT published
  -- =========================================================================
  INSERT INTO property.gov_meeting
    (reference, meeting_type_id, committee_id, ruleset_id, title, meeting_date, start_time, location, status,
     notice_due_by, business_paper_cutoff_at, agenda_due_by, minutes_due_by,
     chair_councillor_id, quorum_required)
  SELECT 'MTG-00004', v_ctte_type, v_aric, rs.id,
         'Audit, Risk and Improvement Committee, ' || to_char(CURRENT_DATE + 10, 'FMDD FMMonth YYYY'),
         CURRENT_DATE + 10, '09:00', 'Committee Room, 135 Rusden Street', 'agenda_draft',
         property.add_business_days(CURRENT_DATE + 10, -3, 'NSW'),
         (property.add_business_days(CURRENT_DATE + 10, -5, 'NSW') + time '17:00')::timestamptz,
         property.add_business_days(CURRENT_DATE + 10, -3, 'NSW'),
         property.add_business_days(CURRENT_DATE + 10, 10, 'NSW'),
         (SELECT id FROM property.councillor WHERE full_name = 'Trevor Nash'), 3
    FROM property.governance_ruleset rs WHERE rs.jurisdiction = 'NSW';
  SELECT id INTO v_m_aric FROM property.gov_meeting WHERE reference = 'MTG-00004';
  PERFORM setval('meta.seq_gov_meeting', 4, true);

  -- =========================================================================
  --  5. The four reports, two of them confidential
  -- =========================================================================
  -- RPT-00009 is the interesting one. The REPORT is public and its item appears
  -- in the public agenda, but one of its sections is is_confidential_only, which
  -- is where migration 0204 says the commercial detail behind a public
  -- recommendation belongs. A councillor who is not a member of the committee
  -- must get the report and not that section, and a filter written by hand on
  -- the item's is_confidential flag would hand it to them.
  FOR r IN SELECT * FROM (VALUES
      (9,  'MTG-00003', 'Footpath renewal programme, Rusden Street precinct', false, NULL::text,  310000.00, 'U-INF',
       'COMMITTEE ONLY ANNEXURE: the schedule of rates tendered by the panel contractor is $214 per square metre.'),
      (10, 'MTG-00003', 'Tender T26-14, Bellevue Road drainage upgrade',      true,  'c',        1284000.00, 'U-INF',
       'COMMITTEE CLOSED SESSION: the preferred tenderer is Harradine Civil Pty Ltd at $1,284,000, which is 8 per cent below the second ranked conforming tender.'),
      (11, 'MTG-00004', 'Internal Audit Plan 2026/27, progress against plan',  false, NULL,             0.00, 'U-COR',
       ''),
      (12, 'MTG-00004', 'Fraud and corruption control review, findings',       true,  'g',              0.00, 'U-COR',
       'AUDIT CLOSED SESSION: the review identified three purchasing cards reconciled by the cardholder rather than by their supervisor.')
    ) AS t(seq, mtg, title, confidential, ground, amount, unit, annexure)
  LOOP
    INSERT INTO property.gov_report
      (reference, title, template_id, chain_id, meeting_id, author_employee_id, responsible_position_id,
       directorate_org_unit_id, status, financial_impact, is_confidential, closure_ground_id, confidential_reason,
       submitted_at, authorised_at, authorised_by_employee_id, ready_for_agenda_at, current_version)
    SELECT 'RPT-' || lpad((r.seq)::text, 5, '0'), r.title, v_tmpl, v_chain,
           (SELECT id FROM property.gov_meeting WHERE reference = r.mtg),
           CASE r.unit WHEN 'U-INF' THEN v_eng_emp ELSE v_fin_emp END,
           CASE r.unit WHEN 'U-INF' THEN (SELECT position_id FROM property.employee WHERE id = v_eng_emp)
                       ELSE (SELECT position_id FROM property.employee WHERE id = v_fin_emp) END,
           ou.id, 'ready_for_agenda', r.amount, r.confidential,
           CASE r.ground WHEN 'c' THEN v_ground_c WHEN 'g' THEN v_ground_g ELSE NULL END,
           CASE WHEN r.ground = 'c' THEN 'The report discusses information that would, if disclosed, confer a commercial advantage on a person with whom Council is conducting business.'
                WHEN r.ground = 'g' THEN 'The report contains advice concerning litigation, and information that would otherwise be privileged from production in legal proceedings.'
                ELSE NULL END,
           now() - interval '18 days', now() - interval '14 days', v_dir_emp, now() - interval '14 days', 1
      FROM property.org_unit ou WHERE ou.code = r.unit;
    SELECT id INTO v_report FROM property.gov_report WHERE reference = 'RPT-' || lpad((r.seq)::text, 5, '0');

    INSERT INTO property.gov_report_section
      (report_id, template_section_id, code, heading, guidance, sort_order, is_mandatory, is_recommendation,
       is_confidential_only, body, row_version, updated_by_employee_id)
    SELECT v_report, s.id, s.code, s.heading, s.guidance, s.sort_order, s.is_mandatory, s.is_recommendation,
           s.is_confidential_only,
           CASE WHEN s.is_confidential_only     THEN r.annexure
                WHEN s.code = 'recommendation'  THEN 'That the Committee receive the report and recommend accordingly to Council.'
                WHEN s.code = 'purpose'         THEN 'This report is presented to the Committee for consideration of ' || lower(r.title) || '.'
                WHEN s.code = 'background'      THEN 'The Committee resolved at its previous meeting to receive a further report on this matter.'
                WHEN s.code = 'discussion'      THEN 'The options available to the Committee are set out below, with the officer''s assessment of each.'
                WHEN s.code = 'financial'       THEN CASE WHEN r.amount = 0 THEN 'There are no direct financial implications arising from this report.'
                                                         ELSE 'The recommendation carries a financial impact of $' || to_char(r.amount, 'FM999,999,990.00') || ', which is provided for in the adopted Operational Plan.' END
                WHEN s.code = 'legal'           THEN 'The recommendation is within the functions delegated to the Committee by Council.'
                ELSE '' END,
           1, v_gov_emp
      FROM property.report_template_section s WHERE s.template_id = v_tmpl;

    INSERT INTO property.gov_report_version (report_id, version_no, reason, snapshot, created_by_employee_id)
    SELECT v_report, 1, 'created from template',
           jsonb_build_object('title', r.title, 'isConfidential', r.confidential, 'status', 'ready_for_agenda',
             'sections', (SELECT jsonb_agg(jsonb_build_object('code', s2.code, 'heading', s2.heading,
                                                             'body', s2.body, 'sortOrder', s2.sort_order)
                                           ORDER BY s2.sort_order)
                            FROM property.gov_report_section s2 WHERE s2.report_id = v_report)),
           v_gov_emp;

    INSERT INTO property.gov_report_approval
      (report_id, chain_id, step_no, name, stage, requires_manager, requires_report_authoriser,
       min_purchase_limit, status, decided_by_employee_id, decided_position_id, decided_via, decided_at, round)
    VALUES
      (v_report, v_chain, 1, 'Manager review', 'review', true, false, NULL, 'approved',
       v_fin_emp, (SELECT position_id FROM property.employee WHERE id = v_fin_emp), 'self', now() - interval '16 days', 1),
      (v_report, v_chain, 2, 'Director authorisation', 'authorise', false, true, r.amount, 'approved',
       v_dir_emp, (SELECT position_id FROM property.employee WHERE id = v_dir_emp), 'self', now() - interval '14 days', 1);
  END LOOP;
  PERFORM setval('meta.seq_gov_report', 12, true);

  -- =========================================================================
  --  6. The two agendas
  -- =========================================================================
  INSERT INTO property.agenda_item
    (meeting_id, section_code, item_no, sort_order, title, report_id, department_org_unit_id,
     is_confidential, closure_ground_id, confidential_reason, status, added_by_employee_id)
  SELECT gr.meeting_id,
         CASE WHEN gr.is_confidential THEN 'confidential' ELSE 'report' END,
         CASE WHEN gr.is_confidential THEN '10.1' ELSE '8.1' END,
         CASE WHEN gr.is_confidential THEN 100001 ELSE 8001 END,
         gr.title, gr.id, gr.directorate_org_unit_id, gr.is_confidential, gr.closure_ground_id,
         gr.confidential_reason,
         CASE WHEN gr.meeting_id = v_m_works THEN 'resolved' ELSE 'not_reached' END,
         v_gov_emp
    FROM property.gov_report gr
   WHERE gr.reference IN ('RPT-00009', 'RPT-00010', 'RPT-00011', 'RPT-00012')
   ORDER BY gr.reference;

  -- One item on the WORKS agenda that carries no report at all, so the public
  -- half of a withheld pack is not just "the reports that happen to be open".
  INSERT INTO property.agenda_item
    (meeting_id, section_code, item_no, sort_order, title, summary, status, added_by_employee_id, added_at)
  VALUES (v_m_works, 'confirmation', '3.1', 3001,
          'Confirmation of the minutes of the previous meeting of the Committee',
          'That the minutes of the previous meeting of the Works and Infrastructure Committee be confirmed as a true record.',
          'resolved', v_gov_emp, now() - interval '12 days');

  -- The publication record for the WORKS agenda, so the meeting looks published
  -- because it WAS published rather than because a timestamp was typed on it.
  INSERT INTO property.gov_publication
    (meeting_id, artefact, visibility, published_at, published_by_employee_id, item_count)
  VALUES
    (v_m_works, 'agenda',         'public',       (CURRENT_DATE - 10)::timestamptz, v_gov_emp, 2),
    (v_m_works, 'business_paper', 'public',       (CURRENT_DATE - 10)::timestamptz, v_gov_emp, 2),
    (v_m_works, 'business_paper', 'confidential', (CURRENT_DATE - 10)::timestamptz, v_gov_emp, 3);
END
$demo$;
-- @demo-end
