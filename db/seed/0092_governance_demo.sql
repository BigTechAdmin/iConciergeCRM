-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0092_governance_demo.sql — a whole council meeting cycle, so the governance
-- module opens with something real in it.
--
-- WHY A WHOLE CYCLE AND NOT THREE ROWS. Every screen in this module reads
-- something another screen produced: the agenda reads authorised reports, the
-- running sheet reads the agenda, the minutes read the resolutions, the decision
-- register reads the published minutes, and an officer's workload reads the
-- actions arising. Seeding one meeting with no reports leaves five screens
-- looking broken to whoever is evaluating the product — which is exactly what
-- happened to the events calendar before seed 0088 was written.
--
-- So this seeds two meetings that between them exercise the whole lifecycle:
--
--   AUGUST — an ordinary meeting that HAPPENED. Agenda published, four items
--   resolved (one of them confidential, one of them carrying a division and a
--   declared pecuniary interest), draft minutes published, decisions in the
--   public register, actions raised against real staff profiles.
--
--   SEPTEMBER — the meeting being PREPARED. One report still in draft, one with
--   its reviewer, one authorised and on the agenda, and one confidential report
--   under s 10A(2)(d). This is the state a governance officer actually looks at.
--
-- It also seeds the people: nine councillors (each linked to a customer record,
-- so the Councillor Requests module and this one are talking about the same
-- human being), and three staff sign-ins with real positions behind them — the
-- General Manager, a Director, and a governance officer — because the whole
-- point of §5 is that a delegation is read from a position rather than typed in.
--
-- Idempotent: the whole thing is guarded on "no meetings exist yet".
-- =============================================================================

DO $demo$
DECLARE
  v_gm_pos       uuid;  v_dir_pos    uuid;  v_gov_pos    uuid;
  v_gm_emp       uuid;  v_dir_emp    uuid;  v_gov_emp    uuid;  v_eng_emp uuid;  v_fin_emp uuid;
  v_ord_type     uuid;  v_tmpl       uuid;  v_chain      uuid;
  v_ground_c     uuid;  v_ground_d   uuid;  v_ground_g   uuid;
  v_aug          uuid;  v_sep        uuid;
  v_report       uuid;  v_item       uuid;  v_res        uuid;  v_minutes uuid;
  v_role_gm      uuid;  v_role_dir   uuid;  v_role_gov   uuid;  v_role_author uuid;
  v_cust         uuid;  v_cr_mayor   uuid;  v_cr_two     uuid;  v_cr_three uuid;
  r              record;
  i              int;
BEGIN
  -- Already seeded? Then nothing here runs again.
  IF EXISTS (SELECT 1 FROM property.gov_meeting) THEN RETURN; END IF;
  -- The org chart from seed 0063 is what the delegations are read from. Without
  -- it there is nothing to demonstrate, so this file stands down rather than
  -- inventing a parallel one.
  SELECT id INTO v_gm_pos  FROM property.position WHERE position_number = 'P0001';
  SELECT id INTO v_dir_pos FROM property.position WHERE position_number = 'P0010';
  IF v_gm_pos IS NULL OR v_dir_pos IS NULL THEN RETURN; END IF;

  SELECT id INTO v_ord_type FROM property.meeting_type WHERE code = 'ORD';
  SELECT id INTO v_tmpl     FROM property.report_template WHERE code = 'STD';
  SELECT id INTO v_chain    FROM property.gov_approval_chain WHERE code = 'STD';
  SELECT g.id INTO v_ground_c FROM property.governance_closure_ground g WHERE g.code = '10A(2)(c)';
  SELECT g.id INTO v_ground_d FROM property.governance_closure_ground g WHERE g.code = '10A(2)(d)';
  SELECT g.id INTO v_ground_g FROM property.governance_closure_ground g WHERE g.code = '10A(2)(g)';
  IF v_ord_type IS NULL OR v_tmpl IS NULL OR v_chain IS NULL THEN RETURN; END IF;

  -- =======================================================================
  --  1. The people
  -- =======================================================================
  -- A governance seat on the org chart. Placed under Corporate Services, where
  -- most NSW councils put it, with a modest purchase delegation — a governance
  -- officer runs the meeting, they do not authorise its reports.
  INSERT INTO property.position
    (position_number, title, org_unit_id, reports_to_id, grade, step, cost_centre,
     is_manager, purchase_limit, approves_leave, approves_timesheets)
  SELECT 'P0120', 'Coordinator Governance', ou.id, v_dir_pos, 'Grade 10', 2, ou.cost_centre,
         true, 20000, true, false
    FROM property.org_unit ou WHERE ou.code = 'U-COR'
  ON CONFLICT (position_number) DO NOTHING;
  SELECT id INTO v_gov_pos FROM property.position WHERE position_number = 'P0120';

  -- The General Manager delegates to the Director of Corporate Services when
  -- away. This is what makes the acting-delegation path in
  -- StaffAuthorityService demonstrable rather than theoretical.
  UPDATE property.position SET acting_delegate_position_id = v_dir_pos
   WHERE id = v_gm_pos AND acting_delegate_position_id IS NULL;

  INSERT INTO property.employee (employee_number, first_name, last_name, email, position_id, status)
  VALUES ('E0120', 'Nadia', 'Brooks', 'nadia.brooks@demo.nsw.gov.au', v_gov_pos, 'active')
  ON CONFLICT (employee_number) DO NOTHING;

  SELECT id INTO v_gm_emp  FROM property.employee WHERE employee_number = 'E0001';
  SELECT id INTO v_dir_emp FROM property.employee WHERE employee_number = 'E0010';
  SELECT id INTO v_gov_emp FROM property.employee WHERE employee_number = 'E0120';
  SELECT id INTO v_eng_emp FROM property.employee WHERE employee_number = 'E0020';   -- Director Infrastructure
  SELECT id INTO v_fin_emp FROM property.employee WHERE employee_number = 'E0100';   -- Manager Finance

  SELECT id INTO v_role_gm     FROM platform.app_role WHERE code = 'general_manager';
  SELECT id INTO v_role_dir    FROM platform.app_role WHERE code = 'report_authoriser';
  SELECT id INTO v_role_gov    FROM platform.app_role WHERE code = 'governance_officer';
  SELECT id INTO v_role_author FROM platform.app_role WHERE code = 'report_author';

  -- Three demonstration sign-ins, each linked to the staff profile whose
  -- POSITION carries the delegation. The passwords are published in the demo
  -- documentation and this whole file is stripped by `seed --clean`, so a real
  -- council install never gets any of them.
  INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
  VALUES
    ('robert', 'robert.delgado@demo.nsw.gov.au', 'Robert Delgado', crypt('lgerp', gen_salt('bf', 10)), v_role_gm,  true, false),
    ('helen',  'helen.marsh@demo.nsw.gov.au',    'Helen Marsh',    crypt('lgerp', gen_salt('bf', 10)), v_role_dir, true, false),
    ('nadia',  'nadia.brooks@demo.nsw.gov.au',   'Nadia Brooks',   crypt('lgerp', gen_salt('bf', 10)), v_role_gov, true, false),
    ('mai',    'mai.kaur@demo.nsw.gov.au',       'Mai Kaur',       crypt('lgerp', gen_salt('bf', 10)), v_role_author, true, false)
  ON CONFLICT (username) DO NOTHING;

  UPDATE property.employee e SET app_user_id = u.id FROM platform.app_user u
   WHERE u.username = 'robert' AND e.employee_number = 'E0001' AND e.app_user_id IS NULL;
  UPDATE property.employee e SET app_user_id = u.id FROM platform.app_user u
   WHERE u.username = 'helen'  AND e.employee_number = 'E0010' AND e.app_user_id IS NULL;
  UPDATE property.employee e SET app_user_id = u.id FROM platform.app_user u
   WHERE u.username = 'nadia'  AND e.employee_number = 'E0120' AND e.app_user_id IS NULL;
  UPDATE property.employee e SET app_user_id = u.id FROM platform.app_user u
   WHERE u.username = 'mai'    AND e.employee_number = 'E0112' AND e.app_user_id IS NULL;

  -- ---- The elected body ---------------------------------------------------
  -- Each councillor gets a CUSTOMER record with is_councillor set, because that
  -- is what the Councillor Requests module reads (migration 0157) and what gives
  -- them a portal sign-in. property.councillor then points at it. One person,
  -- one record, two modules.
  i := 0;
  FOR r IN SELECT * FROM (VALUES
      ('Margaret Hale',   'Central',  true,  false, 'margaret.hale@councillors.demo.nsw.gov.au'),
      ('Douglas Finn',    'Central',  false, true,  'douglas.finn@councillors.demo.nsw.gov.au'),
      ('Priya Raman',     'North',    false, false, 'priya.raman@councillors.demo.nsw.gov.au'),
      ('Alan Trethowan',  'North',    false, false, 'alan.trethowan@councillors.demo.nsw.gov.au'),
      ('Josephine Adeyemi','South',   false, false, 'josephine.adeyemi@councillors.demo.nsw.gov.au'),
      ('Trevor Nash',     'South',    false, false, 'trevor.nash@councillors.demo.nsw.gov.au'),
      ('Bianca Oliveira', 'West',     false, false, 'bianca.oliveira@councillors.demo.nsw.gov.au'),
      ('Ken Yorke',       'West',     false, false, 'ken.yorke@councillors.demo.nsw.gov.au'),
      ('Sandra Pilbeam',  'Central',  false, false, 'sandra.pilbeam@councillors.demo.nsw.gov.au')
    ) AS t(name, ward, mayor, deputy, email)
  LOOP
    i := i + 1;
    INSERT INTO property.customer (customer_number, full_name, email, is_councillor)
    VALUES ('CUST-CLR-' || lpad(i::text, 3, '0'), r.name, r.email, true)
    ON CONFLICT (customer_number) DO NOTHING;
    SELECT id INTO v_cust FROM property.customer WHERE customer_number = 'CUST-CLR-' || lpad(i::text, 3, '0');
    INSERT INTO property.councillor (customer_id, full_name, ward, is_mayor, is_deputy_mayor, email, term_start, sort_order)
    VALUES (v_cust, r.name, r.ward, r.mayor, r.deputy, r.email, DATE '2024-09-14', i * 10)
    ON CONFLICT DO NOTHING;
  END LOOP;
  SELECT id INTO v_cr_mayor FROM property.councillor WHERE full_name = 'Margaret Hale';
  SELECT id INTO v_cr_two   FROM property.councillor WHERE full_name = 'Douglas Finn';
  SELECT id INTO v_cr_three FROM property.councillor WHERE full_name = 'Priya Raman';

  -- =======================================================================
  --  2. The two meetings, with their deadlines computed the real way
  -- =======================================================================
  INSERT INTO property.gov_meeting
    (reference, meeting_type_id, ruleset_id, title, meeting_date, start_time, location, status,
     notice_due_by, notice_given_at, business_paper_cutoff_at, agenda_due_by, minutes_due_by,
     agenda_published_at, minutes_published_at, opened_at, closed_at,
     chair_councillor_id, quorum_required, recording_url)
  SELECT 'MTG-00001', v_ord_type, rs.id, 'Ordinary Council Meeting — August 2026',
         DATE '2026-08-12', '18:00', 'Council Chambers, 135 Rusden Street', 'minutes_published',
         property.add_business_days(DATE '2026-08-12', -3, 'NSW'),
         (DATE '2026-08-12' - 8)::timestamptz,
         (property.add_business_days(DATE '2026-08-12', -5, 'NSW') + time '17:00')::timestamptz,
         property.add_business_days(DATE '2026-08-12', -3, 'NSW'),
         property.add_business_days(DATE '2026-08-12', 10, 'NSW'),
         (DATE '2026-08-12' - 5)::timestamptz, (DATE '2026-08-12' + 4)::timestamptz,
         (DATE '2026-08-12' + time '18:02')::timestamptz, (DATE '2026-08-12' + time '20:41')::timestamptz,
         v_cr_mayor, 5, 'https://webcast.demo.nsw.gov.au/2026-08-12'
    FROM property.governance_ruleset rs WHERE rs.jurisdiction = 'NSW';
  SELECT id INTO v_aug FROM property.gov_meeting WHERE reference = 'MTG-00001';

  INSERT INTO property.gov_meeting
    (reference, meeting_type_id, ruleset_id, title, meeting_date, start_time, location, status,
     notice_due_by, business_paper_cutoff_at, agenda_due_by, minutes_due_by, chair_councillor_id, quorum_required)
  SELECT 'MTG-00002', v_ord_type, rs.id, 'Ordinary Council Meeting — September 2026',
         DATE '2026-09-16', '18:00', 'Council Chambers, 135 Rusden Street', 'agenda_draft',
         property.add_business_days(DATE '2026-09-16', -3, 'NSW'),
         (property.add_business_days(DATE '2026-09-16', -5, 'NSW') + time '17:00')::timestamptz,
         property.add_business_days(DATE '2026-09-16', -3, 'NSW'),
         property.add_business_days(DATE '2026-09-16', 10, 'NSW'),
         v_cr_mayor, 5
    FROM property.governance_ruleset rs WHERE rs.jurisdiction = 'NSW';
  SELECT id INTO v_sep FROM property.gov_meeting WHERE reference = 'MTG-00002';
  PERFORM setval('meta.seq_gov_meeting', 2, true);

  -- Attendance at the August meeting: seven present, one apology, one absent.
  INSERT INTO property.gov_meeting_attendance (meeting_id, councillor_id, status, arrived_at)
  SELECT v_aug, cr.id,
         CASE WHEN cr.full_name = 'Ken Yorke' THEN 'apology'
              WHEN cr.full_name = 'Sandra Pilbeam' THEN 'absent'
              ELSE 'present' END,
         CASE WHEN cr.full_name IN ('Ken Yorke','Sandra Pilbeam') THEN NULL
              ELSE (DATE '2026-08-12' + time '17:55')::timestamptz END
    FROM property.councillor cr WHERE cr.is_active;

  -- =======================================================================
  --  3. The August reports, and what became of them
  -- =======================================================================
  FOR r IN SELECT * FROM (VALUES
      (1, 'Draft Delivery Program Progress Report — Quarter 4',        'report',       false, NULL::text, 120000.00, 'U-COR'),
      (2, 'Rusden Street Footpath Renewal — Tender Evaluation',        'report',       true,  'd',         860000.00, 'U-INF'),
      (3, 'Adoption of the Community Participation Plan',              'report',       false, NULL,         0.00,     'U-ENV'),
      (4, 'Investment Report — July 2026',                             'report',       false, NULL,         NULL,     'U-COR')
    ) AS t(seq, title, section, confidential, ground, amount, unit)
  LOOP
    INSERT INTO property.gov_report
      (reference, title, template_id, chain_id, meeting_id, author_employee_id, responsible_position_id,
       directorate_org_unit_id, status, financial_impact, is_confidential, closure_ground_id, confidential_reason,
       submitted_at, authorised_at, authorised_by_employee_id, ready_for_agenda_at, current_version)
    SELECT 'RPT-' || lpad((r.seq)::text, 5, '0'), r.title, v_tmpl, v_chain, v_aug,
           CASE r.unit WHEN 'U-INF' THEN v_eng_emp WHEN 'U-COR' THEN v_fin_emp ELSE v_gov_emp END,
           CASE r.unit WHEN 'U-INF' THEN (SELECT position_id FROM property.employee WHERE id = v_eng_emp)
                       WHEN 'U-COR' THEN (SELECT position_id FROM property.employee WHERE id = v_fin_emp)
                       ELSE v_gov_pos END,
           ou.id, 'resolved', r.amount, r.confidential,
           CASE r.ground WHEN 'd' THEN v_ground_d WHEN 'c' THEN v_ground_c WHEN 'g' THEN v_ground_g ELSE NULL END,
           CASE WHEN r.confidential THEN 'The report contains the tendered prices and the evaluation panel''s scoring of each tenderer.' ELSE NULL END,
           (DATE '2026-08-12' - 16)::timestamptz, (DATE '2026-08-12' - 9)::timestamptz, v_dir_emp,
           (DATE '2026-08-12' - 9)::timestamptz, 3
      FROM property.org_unit ou WHERE ou.code = r.unit;
    SELECT id INTO v_report FROM property.gov_report WHERE reference = 'RPT-' || lpad((r.seq)::text, 5, '0');

    INSERT INTO property.gov_report_section
      (report_id, template_section_id, code, heading, guidance, sort_order, is_mandatory, is_recommendation, is_confidential_only, body, row_version, updated_by_employee_id)
    SELECT v_report, s.id, s.code, s.heading, s.guidance, s.sort_order, s.is_mandatory, s.is_recommendation, s.is_confidential_only,
           CASE s.code
             WHEN 'recommendation' THEN 'That Council receive and note the report, and adopt the recommendation set out in the body of this report.'
             WHEN 'purpose'        THEN 'This report is presented to Council for consideration of ' || lower(r.title) || '.'
             WHEN 'background'     THEN 'Council last considered this matter at its meeting of 10 June 2026, when it resolved to receive a further report.'
             WHEN 'discussion'     THEN 'The officer''s assessment is set out below, together with the options considered and the reasons the recommendation is preferred.'
             WHEN 'financial'      THEN CASE WHEN r.amount IS NULL THEN 'There are no direct financial implications arising from this report.'
                                             ELSE 'The recommendation carries a financial impact of $' || to_char(r.amount, 'FM999,999,990.00') || ', which is provided for in the adopted budget.' END
             WHEN 'legal'          THEN 'The recommendation is made under the Local Government Act 1993 and is within Council''s delegations.'
             WHEN 'risk'           THEN 'The principal risk is delay. It is mitigated by the timetable set out in the discussion.'
             WHEN 'engagement'     THEN 'The matter was placed on public exhibition for 28 days. Four submissions were received.'
             WHEN 'attachments'    THEN '1. Officer''s assessment.'
             WHEN 'confidential_annexure' THEN CASE WHEN r.confidential
                     THEN 'Tendered prices and the evaluation panel''s scores, by tenderer. Not for publication.' ELSE '' END
             ELSE '' END,
           2, v_gov_emp
      FROM property.report_template_section s WHERE s.template_id = v_tmpl;

    INSERT INTO property.gov_report_version (report_id, version_no, reason, snapshot, created_by_employee_id)
    SELECT v_report, gs.n,
           CASE gs.n WHEN 1 THEN 'created from template' WHEN 2 THEN 'submitted for review' ELSE 'authorised by Director Corporate Services' END,
           jsonb_build_object('title', r.title, 'isConfidential', r.confidential, 'status', 'resolved',
             'sections', (SELECT jsonb_agg(jsonb_build_object('code', s2.code, 'heading', s2.heading,
                                                              'body', CASE WHEN gs.n = 1 THEN '' ELSE s2.body END,
                                                              'sortOrder', s2.sort_order) ORDER BY s2.sort_order)
                            FROM property.gov_report_section s2 WHERE s2.report_id = v_report)),
           v_gov_emp
      FROM generate_series(1, 3) AS gs(n);

    INSERT INTO property.gov_report_approval
      (report_id, chain_id, step_no, name, stage, requires_manager, requires_report_authoriser,
       min_purchase_limit, status, decided_by_employee_id, decided_position_id, decided_via, decided_at, note, round)
    VALUES
      (v_report, v_chain, 1, 'Manager review', 'review', true, false, NULL, 'approved',
       v_fin_emp, (SELECT position_id FROM property.employee WHERE id = v_fin_emp), 'self',
       (DATE '2026-08-12' - 12)::timestamptz, 'Content agreed.', 1),
      (v_report, v_chain, 2, 'Director authorisation', 'authorise', false, true, r.amount, 'approved',
       v_dir_emp, v_dir_pos, 'self', (DATE '2026-08-12' - 9)::timestamptz, NULL, 1);

    INSERT INTO property.agenda_item
      (meeting_id, section_code, item_no, sort_order, title, report_id, department_org_unit_id,
       is_confidential, closure_ground_id, confidential_reason, status, reached_at, finished_at,
       quorum_present, quorum_met, recording_offset_seconds, added_by_employee_id, added_at)
    SELECT v_aug,
           CASE WHEN r.confidential THEN 'confidential' ELSE 'report' END,
           CASE WHEN r.confidential THEN '10.1' ELSE '8.' || r.seq END,
           CASE WHEN r.confidential THEN 100001 ELSE 8000 + r.seq END,
           r.title, v_report, ou.id, r.confidential,
           CASE r.ground WHEN 'd' THEN v_ground_d ELSE NULL END,
           CASE WHEN r.confidential THEN 'The report contains the tendered prices and the evaluation panel''s scoring of each tenderer.' ELSE NULL END,
           'resolved',
           (DATE '2026-08-12' + time '18:20' + (r.seq * interval '18 minutes'))::timestamptz,
           (DATE '2026-08-12' + time '18:34' + (r.seq * interval '18 minutes'))::timestamptz,
           7, true, 900 + r.seq * 780, v_gov_emp, (DATE '2026-08-12' - 6)::timestamptz
      FROM property.org_unit ou WHERE ou.code = r.unit;
  END LOOP;
  PERFORM setval('meta.seq_gov_report', 4, true);

  -- ---- The pecuniary interest, declared against ONE item ------------------
  SELECT ai.id INTO v_item FROM property.agenda_item ai
    JOIN property.gov_report gr ON gr.id = ai.report_id
   WHERE ai.meeting_id = v_aug AND gr.reference = 'RPT-00002';
  INSERT INTO property.gov_interest_declaration
    (meeting_id, agenda_item_id, councillor_id, interest_kind, nature, action_taken, declared_at, recorded_by_employee_id)
  VALUES (v_aug, v_item, v_cr_three, 'pecuniary',
          'A member of my immediate family is employed by one of the tenderers.',
          'left_chamber', (DATE '2026-08-12' + time '19:14')::timestamptz, v_gov_emp);

  -- ---- The resolutions ----------------------------------------------------
  i := 0;
  FOR r IN SELECT ai.id, ai.title, ai.item_no, ai.is_confidential, gr.author_employee_id, gr.reference
             FROM property.agenda_item ai JOIN property.gov_report gr ON gr.id = ai.report_id
            WHERE ai.meeting_id = v_aug ORDER BY ai.sort_order
  LOOP
    i := i + 1;
    INSERT INTO property.gov_resolution
      (agenda_item_id, meeting_id, resolution_no, body, moved_by_councillor_id, seconded_by_councillor_id,
       outcome, votes_for, votes_against, votes_abstain, votes_excluded, division_called,
       quorum_present, quorum_required, quorum_met, is_confidential, published_at, recorded_by_employee_id, recorded_at)
    VALUES (r.id, v_aug, '2026/' || lpad(i::text, 3, '0'),
            'That Council adopt the recommendation in the report on ' || r.title || '.',
            v_cr_two, v_cr_mayor,
            CASE WHEN r.reference = 'RPT-00002' THEN 'carried' ELSE 'carried_unanimously' END,
            CASE WHEN r.reference = 'RPT-00002' THEN 4 ELSE 7 END,
            CASE WHEN r.reference = 'RPT-00002' THEN 2 ELSE 0 END,
            0,
            CASE WHEN r.reference = 'RPT-00002' THEN 1 ELSE 0 END,
            (r.reference = 'RPT-00002'),
            CASE WHEN r.reference = 'RPT-00002' THEN 6 ELSE 7 END, 5, true,
            r.is_confidential,
            CASE WHEN r.is_confidential THEN NULL ELSE (DATE '2026-08-12' + 4)::timestamptz END,
            v_gov_emp, (DATE '2026-08-12' + time '18:30' + (i * interval '18 minutes'))::timestamptz)
    RETURNING id INTO v_res;

    -- The division on the tender report, councillor by councillor, with the
    -- councillor who declared an interest recorded as excluded rather than absent.
    IF r.reference = 'RPT-00002' THEN
      INSERT INTO property.gov_vote (resolution_id, councillor_id, vote, note)
      SELECT v_res, cr.id,
             CASE WHEN cr.id = v_cr_three THEN 'excluded'
                  WHEN cr.full_name IN ('Alan Whitcombe','Trevor Nash') THEN 'against'
                  WHEN cr.full_name IN ('Ken Yorke','Sandra Pilbeam') THEN 'absent'
                  ELSE 'for' END,
             CASE WHEN cr.id = v_cr_three THEN 'declared a pecuniary interest and left the chamber' END
        FROM property.councillor cr WHERE cr.is_active;
    END IF;

    -- Every resolution raises an action against a real staff profile.
    INSERT INTO property.gov_action
      (reference, resolution_id, agenda_item_id, meeting_id, title, detail,
       assigned_employee_id, assigned_position_id, due_date, status)
    SELECT 'ACT-' || lpad(i::text, 5, '0'), v_res, r.id, v_aug,
           'Implement resolution 2026/' || lpad(i::text, 3, '0') || ' — ' || r.title,
           'Arising from the Ordinary Council Meeting of 12 August 2026.',
           r.author_employee_id, e.position_id,
           DATE '2026-08-12' + (i * 21),
           CASE WHEN i = 1 THEN 'completed' WHEN i = 2 THEN 'in_progress' ELSE 'open' END
      FROM property.employee e WHERE e.id = r.author_employee_id;
  END LOOP;
  PERFORM setval('meta.seq_gov_resolution', 4, true);
  PERFORM setval('meta.seq_gov_action', 4, true);
  UPDATE property.gov_action SET completed_at = (DATE '2026-08-25')::timestamptz,
         completed_by_employee_id = assigned_employee_id, completion_note = 'Adopted program published to the website.'
   WHERE reference = 'ACT-00001';

  -- ---- The minutes, published as a draft ---------------------------------
  INSERT INTO property.gov_minutes (meeting_id, status, version_no, drafted_at, published_at)
  VALUES (v_aug, 'published', 2, (DATE '2026-08-12' + 2)::timestamptz, (DATE '2026-08-12' + 4)::timestamptz)
  RETURNING id INTO v_minutes;

  INSERT INTO property.gov_minute_item
    (minutes_id, agenda_item_id, resolution_id, item_no, title, sort_order, is_confidential, body, source,
     confirmed_by_employee_id, confirmed_at)
  SELECT v_minutes, ai.id, res.id, ai.item_no, ai.title, ai.sort_order, ai.is_confidential,
         CASE WHEN d.councillor_id IS NOT NULL
              THEN 'Cr Priya Raman declared a pecuniary interest in this item (a member of my immediate family is employed by one of the tenderers) and left the chamber, taking no part in the debate or the vote.' || chr(10) || chr(10)
              ELSE '' END
         || 'Moved by Cr Douglas Finn, seconded by Cr Margaret Hale:' || chr(10) || chr(10)
         || 'RESOLVED (' || res.resolution_no || ')' || chr(10) || res.body || chr(10) || chr(10)
         || CASE WHEN res.outcome = 'carried_unanimously' THEN 'The motion was CARRIED unanimously.'
                 ELSE 'The motion was CARRIED.' END || chr(10)
         || 'For: ' || res.votes_for || '   Against: ' || res.votes_against || chr(10)
         || 'Quorum: ' || res.quorum_present || ' present, ' || res.quorum_required || ' required.',
         'resolution', v_gov_emp, (DATE '2026-08-12' + 3)::timestamptz
    FROM property.agenda_item ai
    JOIN property.gov_resolution res ON res.agenda_item_id = ai.id
    LEFT JOIN property.gov_interest_declaration d ON d.agenda_item_id = ai.id
   WHERE ai.meeting_id = v_aug;

  INSERT INTO property.gov_minutes_version (minutes_id, version_no, reason, snapshot)
  VALUES (v_minutes, 1, 'pre-populated from the agenda and the resolutions taken', '{"items":[]}'::jsonb),
         (v_minutes, 2, 'reviewed and published as draft minutes',
          jsonb_build_object('items', (SELECT jsonb_agg(jsonb_build_object('itemNo', mi.item_no, 'title', mi.title, 'body', mi.body)
                                                        ORDER BY mi.sort_order)
                                         FROM property.gov_minute_item mi WHERE mi.minutes_id = v_minutes)));

  INSERT INTO property.gov_publication (meeting_id, artefact, visibility, published_at, item_count)
  VALUES (v_aug, 'agenda',         'public',       (DATE '2026-08-12' - 5)::timestamptz, 3),
         (v_aug, 'business_paper', 'public',       (DATE '2026-08-12' - 5)::timestamptz, 3),
         (v_aug, 'business_paper', 'confidential', (DATE '2026-08-12' - 5)::timestamptz, 4),
         (v_aug, 'minutes',        'public',       (DATE '2026-08-12' + 4)::timestamptz, 3),
         (v_aug, 'minutes',        'confidential', (DATE '2026-08-12' + 4)::timestamptz, 1);

  -- The recordkeeping queue, with the honest state it is actually in.
  INSERT INTO property.gov_records_capture
    (artefact_kind, record_id, meeting_id, title, is_confidential, classification, container,
     access_control, status, status_detail, attempts, last_error, next_attempt_at)
  VALUES
    ('agenda',  v_aug, v_aug, 'Agenda — Ordinary Council Meeting — August 2026', false,
     'Governance - Meetings - Agendas', 'MTG-00001', 'Public', 'pending',
     'Content Manager capture is not configured for this council, so nothing has been filed. This row is kept, not discarded, so the gap is visible.', 1,
     'No Content Manager connection is configured. Nothing was sent, and nothing has been filed.', now() + interval '1 day'),
    ('minutes', v_aug, v_aug, 'Minutes (public) — Ordinary Council Meeting — August 2026', false,
     'Governance - Meetings - Minutes', 'MTG-00001', 'Public', 'pending',
     'Content Manager capture is not configured for this council, so nothing has been filed.', 1,
     'No Content Manager connection is configured. Nothing was sent, and nothing has been filed.', now() + interval '1 day'),
    ('minutes', v_aug, v_aug, 'Minutes (confidential) — Ordinary Council Meeting — August 2026', true,
     'Governance - Meetings - Minutes', 'MTG-00001', 'Restricted', 'pending',
     'Content Manager capture is not configured for this council, so nothing has been filed.', 1,
     'No Content Manager connection is configured. Nothing was sent, and nothing has been filed.', now() + interval '1 day');

  -- =======================================================================
  --  4. September — the meeting being prepared, in four states at once
  -- =======================================================================
  FOR r IN SELECT * FROM (VALUES
      (5, 'Quarterly Budget Review Statement — September 2026', 'in_review',        false, NULL::text,  0.00,      'U-COR'),
      (6, 'Kentucky Street Traffic Calming — Consultation Outcomes', 'draft',       false, NULL,        45000.00,  'U-INF'),
      (7, 'Waste Collection Contract — Extension Options',      'ready_for_agenda', false, NULL,        250000.00, 'U-INF'),
      (8, 'Legal Advice — Boundary Dispute, Rusden Street',     'authorised',       true,  'g',         NULL,      'U-COR')
    ) AS t(seq, title, status, confidential, ground, amount, unit)
  LOOP
    INSERT INTO property.gov_report
      (reference, title, template_id, chain_id, meeting_id, author_employee_id, responsible_position_id,
       directorate_org_unit_id, status, financial_impact, is_confidential, closure_ground_id, confidential_reason,
       submitted_at, authorised_at, authorised_by_employee_id, ready_for_agenda_at, current_version)
    SELECT 'RPT-' || lpad((r.seq)::text, 5, '0'), r.title, v_tmpl, v_chain, v_sep,
           CASE r.unit WHEN 'U-INF' THEN v_eng_emp ELSE v_fin_emp END,
           CASE r.unit WHEN 'U-INF' THEN (SELECT position_id FROM property.employee WHERE id = v_eng_emp)
                       ELSE (SELECT position_id FROM property.employee WHERE id = v_fin_emp) END,
           ou.id, r.status, r.amount, r.confidential,
           CASE r.ground WHEN 'g' THEN v_ground_g ELSE NULL END,
           CASE WHEN r.confidential THEN 'The report attaches advice from Council''s solicitors and is subject to legal professional privilege.' ELSE NULL END,
           CASE WHEN r.status <> 'draft' THEN now() - interval '6 days' END,
           CASE WHEN r.status IN ('authorised','ready_for_agenda') THEN now() - interval '2 days' END,
           CASE WHEN r.status IN ('authorised','ready_for_agenda') THEN v_dir_emp END,
           CASE WHEN r.status = 'ready_for_agenda' THEN now() - interval '2 days' END,
           2
      FROM property.org_unit ou WHERE ou.code = r.unit;
    SELECT id INTO v_report FROM property.gov_report WHERE reference = 'RPT-' || lpad((r.seq)::text, 5, '0');

    INSERT INTO property.gov_report_section
      (report_id, template_section_id, code, heading, guidance, sort_order, is_mandatory, is_recommendation, is_confidential_only, body, row_version, updated_by_employee_id)
    SELECT v_report, s.id, s.code, s.heading, s.guidance, s.sort_order, s.is_mandatory, s.is_recommendation, s.is_confidential_only,
           CASE WHEN r.status = 'draft' AND s.code NOT IN ('recommendation','purpose') THEN ''
                WHEN s.code = 'recommendation' THEN 'That Council adopt the recommendation set out in this report.'
                WHEN s.code = 'purpose'        THEN 'This report is presented to Council for consideration of ' || lower(r.title) || '.'
                WHEN s.code = 'background'     THEN 'Council resolved on 12 August 2026 to receive a further report on this matter.'
                WHEN s.code = 'discussion'     THEN 'The options are set out below, with the officer''s assessment of each.'
                WHEN s.code = 'financial'      THEN CASE WHEN r.amount IS NULL OR r.amount = 0 THEN 'There are no direct financial implications arising from this report.'
                                                        ELSE 'The recommendation carries a financial impact of $' || to_char(r.amount, 'FM999,999,990.00') || '.' END
                WHEN s.code = 'legal'          THEN 'The recommendation is within Council''s delegations under the Local Government Act 1993.'
                WHEN s.code = 'confidential_annexure' THEN CASE WHEN r.confidential THEN 'Advice of Council''s solicitors dated 28 August 2026. Privileged — not for publication.' ELSE '' END
                ELSE '' END,
           1, v_gov_emp
      FROM property.report_template_section s WHERE s.template_id = v_tmpl;

    INSERT INTO property.gov_report_version (report_id, version_no, reason, snapshot, created_by_employee_id)
    SELECT v_report, gs.n, CASE gs.n WHEN 1 THEN 'created from template' ELSE 'sections drafted' END,
           jsonb_build_object('title', r.title, 'isConfidential', r.confidential, 'status', r.status,
             'sections', (SELECT jsonb_agg(jsonb_build_object('code', s2.code, 'heading', s2.heading,
                                                              'body', CASE WHEN gs.n = 1 THEN '' ELSE s2.body END,
                                                              'sortOrder', s2.sort_order) ORDER BY s2.sort_order)
                            FROM property.gov_report_section s2 WHERE s2.report_id = v_report)),
           v_gov_emp
      FROM generate_series(1, 2) AS gs(n);

    -- The approval chain, in the state this particular report is actually in —
    -- which is what makes §3.4's "a status a report author can check themselves"
    -- visible on a fresh install.
    IF r.status <> 'draft' THEN
      INSERT INTO property.gov_report_approval
        (report_id, chain_id, step_no, name, stage, requires_manager, requires_report_authoriser,
         min_purchase_limit, status, decided_by_employee_id, decided_position_id, decided_via, decided_at, round)
      VALUES
        (v_report, v_chain, 1, 'Manager review', 'review', true, false, NULL,
         CASE WHEN r.status = 'in_review' THEN 'pending' ELSE 'approved' END,
         CASE WHEN r.status = 'in_review' THEN NULL ELSE v_fin_emp END,
         CASE WHEN r.status = 'in_review' THEN NULL ELSE (SELECT position_id FROM property.employee WHERE id = v_fin_emp) END,
         CASE WHEN r.status = 'in_review' THEN NULL ELSE 'self' END,
         CASE WHEN r.status = 'in_review' THEN NULL ELSE now() - interval '4 days' END, 1),
        (v_report, v_chain, 2, 'Director authorisation', 'authorise', false, true, r.amount,
         CASE WHEN r.status IN ('authorised','ready_for_agenda') THEN 'approved' ELSE 'pending' END,
         CASE WHEN r.status IN ('authorised','ready_for_agenda') THEN v_dir_emp END,
         CASE WHEN r.status IN ('authorised','ready_for_agenda') THEN v_dir_pos END,
         CASE WHEN r.status IN ('authorised','ready_for_agenda') THEN 'self' END,
         CASE WHEN r.status IN ('authorised','ready_for_agenda') THEN now() - interval '2 days' END, 1);
    END IF;
  END LOOP;
  PERFORM setval('meta.seq_gov_report', 8, true);

  -- One contributor invited to ONE section — the shape §6.2 describes, so the
  -- screen has something to show and the rule has something to bite on.
  INSERT INTO property.gov_report_contributor (report_id, employee_id, section_id, access, invited_by_employee_id)
  SELECT gr.id, v_fin_emp, s.id, 'write', v_eng_emp
    FROM property.gov_report gr
    JOIN property.gov_report_section s ON s.report_id = gr.id AND s.code = 'financial'
   WHERE gr.reference = 'RPT-00006';

  -- A change request threaded against a specific section, not a general note.
  INSERT INTO property.gov_report_comment (report_id, section_id, kind, body, status, author_employee_id)
  SELECT gr.id, s.id, 'change_request',
         'The consultation outcomes need a breakdown by street before this goes to Council — four of the submissions are from one household.',
         'open', v_dir_emp
    FROM property.gov_report gr
    JOIN property.gov_report_section s ON s.report_id = gr.id AND s.code = 'engagement'
   WHERE gr.reference = 'RPT-00006';

  -- The September agenda in draft: the ready report, the authorised confidential
  -- one, and a notice of motion added by hand.
  INSERT INTO property.agenda_item
    (meeting_id, section_code, item_no, sort_order, title, report_id, department_org_unit_id,
     is_confidential, closure_ground_id, confidential_reason, status, added_by_employee_id)
  SELECT v_sep, CASE WHEN gr.is_confidential THEN 'confidential' ELSE 'report' END,
         CASE WHEN gr.is_confidential THEN '10.1' ELSE '8.1' END,
         CASE WHEN gr.is_confidential THEN 100001 ELSE 8001 END,
         gr.title, gr.id, gr.directorate_org_unit_id, gr.is_confidential, gr.closure_ground_id,
         gr.confidential_reason, 'not_reached', v_gov_emp
    FROM property.gov_report gr WHERE gr.reference IN ('RPT-00007', 'RPT-00008');

  INSERT INTO property.agenda_item
    (meeting_id, section_code, item_no, sort_order, title, summary, status,
     moved_by_councillor_id, added_by_employee_id, added_at)
  VALUES (v_sep, 'notice_of_motion', '6.1', 6001,
          'Notice of Motion — Tree canopy targets for the Kentucky Street precinct',
          'That Council receive a report on the feasibility of a 30% canopy target for the Kentucky Street precinct by 2031.',
          'not_reached', v_cr_three, v_gov_emp, now() - interval '3 days');
END
$demo$;
-- @demo-end
