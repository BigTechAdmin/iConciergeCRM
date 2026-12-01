/* =============================================================================
 * PROCESS MAPPING - roles, permissions and three worked processes.
 *
 * Idempotent. Everything keys on a stable code and every insert is guarded, so
 * a council upgrading gets the roles without getting a second copy of the
 * demonstration maps.
 *
 * ========================= WHY THE DEMO MAPS ARE REAL =========================
 *
 * A demonstration process that says "Step 1: do the thing" teaches nobody what
 * the module is for. These three are mapped the way a council actually maps,
 * against real FA450 classes, with the durations in the shape councils report:
 * a short task sitting inside a long wait.
 *
 * The road hazard pair is the important one. It ships as a CURRENT state map
 * and a FUTURE state map of the same process, with a service review joining
 * them, because the gap between the two is the only honest way to show what an
 * improvement is worth. The future map is not faster because somebody typed a
 * smaller number: it removes two handoffs and a rework loop, and the arithmetic
 * follows from that.
 *
 * Seeds carry a demonstration half that `run.js seed --clean` withholds from a
 * real council, which is why sections 2 onwards are grouped under that guard in
 * the loader's convention and the permissions above it are not.
 * ===========================================================================*/

/* ---------------------------------------------------------------------------
 * 1. ROLES AND PERMISSIONS
 *
 * Six permissions, because the six things people do here carry different risk:
 *
 *   process.view     read the register and any published map.
 *   process.edit     create a process and work on its DRAFT. Cannot publish, so
 *                    this is the safe grant for a mapping workshop.
 *   process.publish  make a draft the version the council reads. The gate.
 *   process.review   run a service review and record findings.
 *   process.run      start and advance a live run of a process.
 *   process.admin    retire a process and attach one to a register, which is
 *                    the action that can start creating work.
 *
 * Granted here rather than in the migration because migrations run BEFORE seeds
 * and the roles this has to reach are created by seed 0003.
 * ------------------------------------------------------------------------- */
INSERT INTO platform.app_role (code, name, description, permissions, is_system)
VALUES
  ('business_improvement_officer', 'Business Improvement Officer',
   'Maps how work is actually done and runs service reviews. Can build and amend a draft map and record findings, and deliberately cannot publish: the decision that a map is now what the council does belongs to the process owner, not to the person who drew it.',
   ARRAY['process.view','process.edit','process.review','people.view'], true),
  ('process_owner', 'Process Owner',
   'Accountable for one or more processes. Publishes the map, answers the review when it falls due, and maintains the continuity assessment.',
   ARRAY['process.view','process.edit','process.publish','people.view'], true)
ON CONFLICT (code) DO NOTHING;

/* The records officer gets edit, not just view. The link from a step to a
 * disposal class is records work, and a records officer who can only read the
 * map cannot correct the one part of it that is theirs. */
UPDATE platform.app_role
   SET permissions = permissions || ARRAY['process.view','process.edit']
 WHERE code IN ('records_officer','records_manager')
   AND NOT ('process.view' = ANY(permissions))
   AND NOT ('process.*' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));

/* Read-only for the roles that will be asked about a process but do not map
 * one. Publishing, reviewing, running and administering are separate grants and
 * are decisions for whoever administers the council's roles. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'process.view')
 WHERE code IN ('governance_officer','finance_officer','rates_officer','privacy_officer')
   AND NOT ('process.view' = ANY(permissions))
   AND NOT ('process.*' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));

/* The General Manager publishes and runs, because on a small council they do.
 * Still not process.admin: retiring a process is a deliberate administrative
 * act and benefits from being awkward. */
UPDATE platform.app_role
   SET permissions = permissions || ARRAY['process.view','process.publish','process.run']
 WHERE code = 'general_manager'
   AND NOT ('process.view' = ANY(permissions))
   AND NOT ('process.*' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));

/* ---------------------------------------------------------------------------
 * 2. DEMONSTRATION PROCESSES
 *
 * Fenced whole. The block is one statement, and the fence has to sit at a
 * statement boundary or the loader refuses the file rather than handing
 * Postgres an unterminated dollar-quoted body.
 * ------------------------------------------------------------------------- */
-- @demo-begin
DO $seed$
DECLARE
  v_proc_da     uuid;
  v_proc_haz    uuid;
  v_proc_waste  uuid;
  v_ver         uuid;
  v_ver_future  uuid;
  v_lane_cust   uuid;
  v_lane_admin  uuid;
  v_lane_officer uuid;
  v_lane_mgr    uuid;
  v_lane_sys    uuid;
  v_lane_crew   uuid;
  s1 uuid; s2 uuid; s3 uuid; s4 uuid; s5 uuid; s6 uuid; s7 uuid; s8 uuid; s9 uuid; s10 uuid;
  v_pos_dir_env uuid;
  v_pos_gm      uuid;
  v_pos_mgr_inf uuid;
  v_pos_coord   uuid;
  v_ou_env      uuid;
  v_ou_inf      uuid;
BEGIN
  /* Only build the demonstration data once. The register code is the identity,
     so an upgrade that re-runs this seed adds nothing. */
  IF EXISTS (SELECT 1 FROM process.process WHERE code IN ('PROC-0001','PROC-0002','PROC-0003')) THEN
    RETURN;
  END IF;

  SELECT id INTO v_pos_dir_env FROM property.position WHERE position_number = 'P0040';
  SELECT id INTO v_pos_gm      FROM property.position WHERE position_number = 'P0001';
  SELECT id INTO v_pos_mgr_inf FROM property.position WHERE position_number = 'P0020';
  SELECT id INTO v_pos_coord   FROM property.position WHERE position_number = 'P0120';
  SELECT id INTO v_ou_env      FROM property.org_unit WHERE code = 'U-ENV';
  SELECT id INTO v_ou_inf      FROM property.org_unit WHERE code = 'U-INF';

  /* ======================================================================
   * PROC-0001  Assess a development application
   *
   * The statutory one. Mapped to show a delegation that is checked rather
   * than asserted: the determination step needs a delegate, and the map
   * names the position holding it.
   * ==================================================================== */
  INSERT INTO process.process
    (code, name, purpose, trigger_text, outcome_text, org_unit_id, owner_position_id,
     classification_number, classification_name, status, review_months,
     last_reviewed_on, next_review_on, criticality, mtpd_hours, rto_hours, rpo_hours,
     statutory_basis, volume_per_year, volume_basis, description)
  VALUES
    ('PROC-0001', 'Assess a development application',
     'Determine a development application lawfully and within the statutory timeframe.',
     'A development application is lodged through the NSW Planning Portal or over the counter.',
     'A determination is issued, and the consent or refusal is notified and registered.',
     v_ou_env, v_pos_dir_env,
     '450.09.03', 'Other applications', 'published', 12,
     current_date - interval '3 months', current_date + interval '9 months',
     'critical', 72, 24, 24,
     '40 days, Environmental Planning and Assessment Act 1979', 640, 'Determinations, 2025/26',
     'Covers residential and minor commercial applications determined under delegation. Significant applications reported to council follow PROC-0001 up to determination and then the council report process.')
  RETURNING id INTO v_proc_da;

  INSERT INTO process.version (process_id, version_no, state, map_kind, change_note, effective_from, published_at)
  VALUES (v_proc_da, 1, 'published', 'current',
          'First mapped during the 2026 development services review.',
          current_date - interval '3 months', now() - interval '3 months')
  RETURNING id INTO v_ver;

  INSERT INTO process.lane (version_id, name, kind, sort_order, external_party)
       VALUES (v_ver, 'Applicant', 'customer', 10, 'Applicant or their agent') RETURNING id INTO v_lane_cust;
  INSERT INTO process.lane (version_id, name, kind, sort_order, org_unit_id)
       VALUES (v_ver, 'Development Services support', 'org_unit', 20, v_ou_env) RETURNING id INTO v_lane_admin;
  INSERT INTO process.lane (version_id, name, kind, sort_order, org_unit_id)
       VALUES (v_ver, 'Town Planner', 'role', 30, v_ou_env) RETURNING id INTO v_lane_officer;
  INSERT INTO process.lane (version_id, name, kind, position_id, sort_order)
       VALUES (v_ver, 'Director Environment and Planning', 'position', v_pos_dir_env, 40) RETURNING id INTO v_lane_mgr;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, is_value_add, is_mandatory, mandatory_basis, entity_code)
  VALUES (v_ver, v_lane_cust, 1, '1', 'Application lodged', 'start',
          'Received from the NSW Planning Portal, or lodged at the customer service counter.',
          NULL, NULL, true, false, NULL, 'da_application') RETURNING id INTO s1;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, is_value_add, is_mandatory, mandatory_basis, entity_code)
  VALUES (v_ver, v_lane_admin, 2, '2', 'Check the application is complete', 'task',
          'Plans, owners consent, cost of works, and the fee. An incomplete application is returned rather than registered.',
          45, 480, true, true, 'EP&A Regulation, lodgement requirements', 'da_application') RETURNING id INTO s2;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes)
  VALUES (v_ver, v_lane_admin, 3, '3', 'Is it complete?', 'decision',
          'The one decision that decides whether the statutory clock starts.', 5, 0) RETURNING id INTO s3;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, is_value_add, is_rework)
  VALUES (v_ver, v_lane_admin, 4, '4', 'Request the missing information', 'task',
          'Returned to the applicant. The application is not registered and no clock runs.',
          20, 2880, false, true) RETURNING id INTO s4;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, is_mandatory, mandatory_basis, entity_code)
  VALUES (v_ver, v_lane_admin, 5, '5', 'Register and notify neighbours', 'task',
          'Registered, fees receipted, and neighbour notification issued where the controls require it.',
          60, 1440, true, 'Community Participation Plan', 'da_application') RETURNING id INTO s5;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, is_value_add)
  VALUES (v_ver, v_lane_cust, 6, '6', 'Notification period', 'wait',
          'Fourteen days. No council work happens and the clock runs.',
          0, 20160, false) RETURNING id INTO s6;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, is_mandatory, mandatory_basis, entity_code)
  VALUES (v_ver, v_lane_officer, 7, '7', 'Assess the application', 'task',
          'Assessment against the LEP, the DCP and the heads of consideration, and consideration of any submissions.',
          420, 14400, true, 'EP&A Act s4.15', 'da_application') RETURNING id INTO s7;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes)
  VALUES (v_ver, v_lane_officer, 8, '8', 'Within delegation?', 'decision',
          'Applications outside delegation, or attracting ten or more submissions, are reported to council instead.',
          10, 0) RETURNING id INTO s8;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, approver_position_id, approval_limit, approval_basis, entity_code)
  VALUES (v_ver, v_lane_mgr, 9, '9', 'Determine the application', 'approval',
          'Consent with conditions, or refusal with reasons.',
          60, 2880, v_pos_dir_env, 200000, 'Instrument of delegation, Director Environment and Planning', 'da_application') RETURNING id INTO s9;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, entity_code)
  VALUES (v_ver, v_lane_admin, 10, '10', 'Issue and register the determination', 'end',
          'Determination notice issued to the applicant, published on the register, and the file sentenced.',
          30, 1440, 'da_application') RETURNING id INTO s10;

  INSERT INTO process.transition (version_id, from_step_id, to_step_id, condition_label, is_default, sort_order) VALUES
    (v_ver, s1, s2, NULL, true, 10),
    (v_ver, s2, s3, NULL, true, 20),
    (v_ver, s3, s4, 'No, something is missing', false, 30),
    (v_ver, s3, s5, 'Yes', true, 40),
    (v_ver, s4, s2, 'Information received', true, 50),
    (v_ver, s5, s6, NULL, true, 60),
    (v_ver, s6, s7, NULL, true, 70),
    (v_ver, s7, s8, NULL, true, 80),
    (v_ver, s8, s9, 'Yes, determine under delegation', true, 90),
    (v_ver, s8, s10, 'No, report to council', false, 100),
    (v_ver, s9, s10, NULL, true, 110);

  INSERT INTO process.step_record (step_id, record_name, action, classification_number, entity_code, is_evidence, notes) VALUES
    (s5, 'Development application file', 'created', '450.09.03', 'da_application', true,
     'The file the whole process hangs off. Sentenced when the application is determined.'),
    (s5, 'Neighbour notification letters', 'created', '450.09.03', 'da_application', true, NULL),
    (s7, 'Submissions received', 'used', '450.09.03', 'da_application', true,
     'Submissions form part of the application file and are not sentenced separately.'),
    (s7, 'Assessment report', 'created', '450.09.03', 'da_application', true,
     'The evidence that the heads of consideration were addressed.'),
    (s9, 'Determination and conditions of consent', 'created', '450.09.03', 'da_application', true, NULL),
    (s10, 'Register of applications and consents', 'amended', '450.09.01', 'da_application', true,
     'The summary register is a separate class with a longer retention than the application file.');

  INSERT INTO process.dependency (process_id, kind, name, provider, is_single_point, alternative, tolerance_hours, notes) VALUES
    (v_proc_da, 'system', 'NSW Planning Portal', 'Department of Planning, Housing and Infrastructure', true,
     'Counter lodgement can continue, but applications already in the Portal cannot be progressed.', 24,
     'Lodgement is mandated through the Portal, so there is no lawful alternative intake for most applications.'),
    (v_proc_da, 'system', 'LGERP development applications register', 'Big Technology Consulting', false,
     'Paper file and a spreadsheet, for a short outage only.', 8, NULL),
    (v_proc_da, 'person', 'Accredited certifier for building matters', 'Panel of certifiers', false,
     'Three certifiers on the panel.', 72, NULL),
    (v_proc_da, 'data', 'Planning controls, LEP and DCP mapping', 'Council GIS', false,
     'Published PDFs of the mapping.', 48, NULL);

  INSERT INTO process.process_link (process_id, entity_code, type_key, auto_start, notes)
  VALUES (v_proc_da, 'da_application', NULL, false,
          'Attached for reference. Auto-start is off, because starting a run for every application lodged is a decision the council makes, not a default we impose.');

  /* ======================================================================
   * PROC-0002  Respond to a reported road hazard
   *
   * Two maps of one process. The current state has five lane crossings and a
   * rework loop caused by a crew arriving without enough information. The
   * future state removes two crossings and the loop by capturing the detail at
   * intake. Nothing is faster by assertion.
   * ==================================================================== */
  INSERT INTO process.process
    (code, name, purpose, trigger_text, outcome_text, org_unit_id, owner_position_id,
     classification_number, classification_name, status, review_months,
     last_reviewed_on, next_review_on, criticality, mtpd_hours, rto_hours, rpo_hours,
     statutory_basis, volume_per_year, volume_basis, description)
  VALUES
    ('PROC-0002', 'Respond to a reported road hazard',
     'Make a reported hazard on the road network safe, and repair it.',
     'A resident, a councillor or a works crew reports a pothole, a fallen branch or a damaged sign.',
     'The hazard is made safe, the repair is completed, and the reporter is told what happened.',
     v_ou_inf, v_pos_mgr_inf,
     '450.21.08', 'Routine management of infrastructure', 'under_review', 12,
     current_date - interval '10 months', current_date + interval '2 months',
     'critical', 24, 8, 8,
     'Civil Liability Act 1992 s45, and the council risk management plan', 4200, 'Requests received, 2025/26',
     'The highest volume field process the council runs, and the one most often cited in a claim. A defect that was reported and not actioned is the exposure, which is why the map records where the evidence is written.')
  RETURNING id INTO v_proc_haz;

  /* --- the current state ------------------------------------------------ */
  INSERT INTO process.version (process_id, version_no, state, map_kind, change_note, effective_from, published_at)
  VALUES (v_proc_haz, 1, 'published', 'current',
          'Mapped in a workshop with the works crews, February 2026. This is what happens today, not what the procedure says.',
          current_date - interval '10 months', now() - interval '10 months')
  RETURNING id INTO v_ver;

  INSERT INTO process.lane (version_id, name, kind, sort_order, external_party)
       VALUES (v_ver, 'Resident', 'customer', 10, 'Resident or councillor') RETURNING id INTO v_lane_cust;
  INSERT INTO process.lane (version_id, name, kind, sort_order, org_unit_id)
       VALUES (v_ver, 'Customer Service', 'org_unit', 20, NULL) RETURNING id INTO v_lane_admin;
  INSERT INTO process.lane (version_id, name, kind, sort_order, org_unit_id)
       VALUES (v_ver, 'Works coordinator', 'role', 30, v_ou_inf) RETURNING id INTO v_lane_officer;
  INSERT INTO process.lane (version_id, name, kind, sort_order, org_unit_id)
       VALUES (v_ver, 'Works crew', 'role', 40, v_ou_inf) RETURNING id INTO v_lane_crew;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes, entity_code)
  VALUES (v_ver, v_lane_cust, 1, '1', 'Hazard reported', 'start',
          'By phone, at the counter, or through the resident app.', NULL, NULL, 'service_request') RETURNING id INTO s1;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, entity_code)
  VALUES (v_ver, v_lane_admin, 2, '2', 'Raise a service request', 'task',
          'Location taken as free text. Photographs are rarely captured on a phone report.',
          8, 30, 'service_request') RETURNING id INTO s2;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, is_value_add)
  VALUES (v_ver, v_lane_officer, 3, '3', 'Review the day''s requests', 'task',
          'Batched once a day, which is where most of the delay lives.',
          15, 1440, false) RETURNING id INTO s3;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes)
  VALUES (v_ver, v_lane_officer, 4, '4', 'Enough detail to act?', 'decision',
          'A location like "near the shops" cannot be dispatched.', 5, 0) RETURNING id INTO s4;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, is_value_add, is_rework)
  VALUES (v_ver, v_lane_admin, 5, '5', 'Ring the reporter back for detail', 'task',
          'Roughly one report in four. Two attempts on average before contact is made.',
          18, 2880, false, true) RETURNING id INTO s5;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes)
  VALUES (v_ver, v_lane_officer, 6, '6', 'Allocate to a crew', 'task',
          'Written on the run sheet for the next available crew.', 10, 960) RETURNING id INTO s6;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, is_mandatory, mandatory_basis, entity_code)
  VALUES (v_ver, v_lane_crew, 7, '7', 'Inspect and make safe', 'task',
          'Signs and cones, or an immediate temporary repair.',
          45, 120, true, 'Council risk management plan, make safe within 24 hours of assessment', 'service_request') RETURNING id INTO s7;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes, entity_code)
  VALUES (v_ver, v_lane_crew, 8, '8', 'Complete the repair', 'task',
          'Permanent repair, scheduled with the next works program in the area.',
          90, 10080, 'service_request') RETURNING id INTO s8;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, is_value_add)
  VALUES (v_ver, v_lane_officer, 9, '9', 'Close the request', 'task',
          'Typed up from the paper run sheet, often several days after the work was done.',
          12, 2880, false) RETURNING id INTO s9;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes, entity_code)
  VALUES (v_ver, v_lane_admin, 10, '10', 'Tell the reporter', 'end',
          'Finalisation notice.', 5, 60, 'service_request') RETURNING id INTO s10;

  INSERT INTO process.transition (version_id, from_step_id, to_step_id, condition_label, is_default, sort_order) VALUES
    (v_ver, s1, s2, NULL, true, 10),
    (v_ver, s2, s3, NULL, true, 20),
    (v_ver, s3, s4, NULL, true, 30),
    (v_ver, s4, s5, 'No', false, 40),
    (v_ver, s4, s6, 'Yes', true, 50),
    (v_ver, s5, s6, 'Detail obtained', true, 60),
    (v_ver, s6, s7, NULL, true, 70),
    (v_ver, s7, s8, NULL, true, 80),
    (v_ver, s8, s9, NULL, true, 90),
    (v_ver, s9, s10, NULL, true, 100);

  INSERT INTO process.step_record (step_id, record_name, action, classification_number, entity_code, is_evidence, notes) VALUES
    (s2, 'Service request', 'created', '450.21.08', 'service_request', true,
     'The report itself. In a claim this is the record that proves what the council was told and when.'),
    (s7, 'Make safe inspection note', 'created', '450.21.08', 'service_request', true,
     'Currently written on a paper run sheet and typed up later, so the time recorded is not the time of the inspection. Noted as a finding in review PR-0001.'),
    (s8, 'Repair completion record', 'created', '450.21.08', 'service_request', true, NULL),
    (s10, 'Finalisation notice to the reporter', 'created', '450.21.08', 'service_request', false, NULL);

  /* --- the future state -------------------------------------------------- */
  INSERT INTO process.version (process_id, version_no, state, map_kind, change_note, effective_from)
  VALUES (v_proc_haz, 2, 'draft', 'future',
          'Proposed in service review PR-0001. Detail is captured at intake so the callback loop disappears, allocation happens on receipt rather than in a daily batch, and the crew closes the request in the field.',
          current_date + interval '2 months')
  RETURNING id INTO v_ver_future;

  INSERT INTO process.lane (version_id, name, kind, sort_order, external_party)
       VALUES (v_ver_future, 'Resident', 'customer', 10, 'Resident or councillor') RETURNING id INTO v_lane_cust;
  INSERT INTO process.lane (version_id, name, kind, sort_order, system_name)
       VALUES (v_ver_future, 'LGERP intake', 'system', 20, 'LGERP resident app and AI intake') RETURNING id INTO v_lane_sys;
  INSERT INTO process.lane (version_id, name, kind, sort_order, org_unit_id)
       VALUES (v_ver_future, 'Works coordinator', 'role', 30, v_ou_inf) RETURNING id INTO v_lane_officer;
  INSERT INTO process.lane (version_id, name, kind, sort_order, org_unit_id)
       VALUES (v_ver_future, 'Works crew', 'role', 40, v_ou_inf) RETURNING id INTO v_lane_crew;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes, entity_code)
  VALUES (v_ver_future, v_lane_cust, 1, '1', 'Hazard reported', 'start',
          'Through the resident app, with a photograph and a located address.', NULL, NULL, 'service_request') RETURNING id INTO s1;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, system_name, entity_code)
  VALUES (v_ver_future, v_lane_sys, 2, '2', 'Classify and locate the report', 'system',
          'The request type and the full address are resolved at intake, and the photograph is attached. A report that cannot be located asks the resident there and then, while they are still standing at the hazard.',
          0, 2, 'LGERP AI intake', 'service_request') RETURNING id INTO s2;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, entity_code)
  VALUES (v_ver_future, v_lane_officer, 3, '3', 'Allocate to a crew', 'task',
          'On receipt, from the request queue, with the photograph and location already on it.',
          6, 120, 'service_request') RETURNING id INTO s3;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, is_mandatory, mandatory_basis, entity_code)
  VALUES (v_ver_future, v_lane_crew, 4, '4', 'Inspect and make safe', 'task',
          'Signs and cones, or an immediate temporary repair.',
          45, 120, true, 'Council risk management plan, make safe within 24 hours of assessment', 'service_request') RETURNING id INTO s4;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes, entity_code)
  VALUES (v_ver_future, v_lane_crew, 5, '5', 'Complete the repair', 'task',
          'Permanent repair, scheduled with the next works program in the area.',
          90, 10080, 'service_request') RETURNING id INTO s5;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, entity_code)
  VALUES (v_ver_future, v_lane_crew, 6, '6', 'Close in the field', 'end',
          'Closed on the crew device as the work finishes, which also sends the finalisation notice. The time recorded is the time the work happened.',
          4, 5, 'service_request') RETURNING id INTO s6;

  INSERT INTO process.transition (version_id, from_step_id, to_step_id, condition_label, is_default, sort_order) VALUES
    (v_ver_future, s1, s2, NULL, true, 10),
    (v_ver_future, s2, s3, NULL, true, 20),
    (v_ver_future, s3, s4, NULL, true, 30),
    (v_ver_future, s4, s5, NULL, true, 40),
    (v_ver_future, s5, s6, NULL, true, 50);

  INSERT INTO process.step_record (step_id, record_name, action, classification_number, entity_code, is_evidence, notes) VALUES
    (s2, 'Service request, with photograph and located address', 'created', '450.21.08', 'service_request', true,
     'Same class as today. What changes is that the evidence is complete at the moment of the report.'),
    (s4, 'Make safe inspection note', 'created', '450.21.08', 'service_request', true,
     'Recorded in the field, so the timestamp is the inspection time. This is the finding PR-0001 exists to fix.'),
    (s5, 'Repair completion record', 'created', '450.21.08', 'service_request', true, NULL);

  INSERT INTO process.dependency (process_id, kind, name, provider, is_single_point, alternative, tolerance_hours, notes) VALUES
    (v_proc_haz, 'system', 'LGERP service requests', 'Big Technology Consulting', false,
     'Paper job sheets, which the depot already keeps for after-hours work.', 12, NULL),
    (v_proc_haz, 'equipment', 'Signage and traffic control stock', 'Depot store', true,
     'None. Without signage a hazard cannot lawfully be left made safe.', 4,
     'The single point of failure that nobody lists, because it is a shed rather than a system.'),
    (v_proc_haz, 'person', 'After-hours on-call works officer', 'Roster', true,
     'Escalation to the Director, who is not always contactable.', 2, NULL),
    (v_proc_haz, 'supplier', 'Emergency traffic control contractor', 'Panel contract', false,
     'Two contractors on the panel.', 24, NULL);

  INSERT INTO process.process_link (process_id, entity_code, type_key, auto_start, notes)
  VALUES (v_proc_haz, 'service_request', 'ROAD_HAZARD', false,
          'Attached to the road hazard request type. Auto-start off until the future state map is published.');

  INSERT INTO process.review
    (process_id, code, title, status, baseline_version_id, target_version_id, lead_position_id,
     started_on, due_on, scope, findings, decisions)
  VALUES
    (v_proc_haz, 'PR-0001', 'Road hazard response: intake and closure', 'in_progress',
     v_ver, v_ver_future, v_pos_coord,
     current_date - interval '6 weeks', current_date + interval '6 weeks',
     'Intake through to closure. Excludes the works program itself and the setting of repair standards.',
     'Three findings. One, a quarter of reports cannot be dispatched without ringing the reporter back, and the callback takes two attempts on average. Two, requests are reviewed in a single daily batch, so a hazard reported at nine in the morning waits until the following day before anyone looks at it. Three, the make safe inspection is written on paper and typed up days later, so the record of when the council made a hazard safe is not the time it actually did. The third finding is the one that matters in a claim.',
     'Capture the location and a photograph at intake through the resident app. Allocate on receipt rather than in a daily batch. Close in the field on the crew device. Not agreed: buying a separate works management system, which was considered and set aside because the gap is in intake and closure, not in scheduling.');

  /* ======================================================================
   * PROC-0003  Book a bulky waste collection
   *
   * The small one. Included because a process register that only holds the
   * council's three hardest processes gets used once, and because it shows a
   * process whose records are sentenced under a facilitative class with a
   * short retention, which is a different records conversation.
   * ==================================================================== */
  INSERT INTO process.process
    (code, name, purpose, trigger_text, outcome_text, org_unit_id, owner_position_id,
     classification_number, classification_name, status, review_months,
     last_reviewed_on, next_review_on, criticality, mtpd_hours, rto_hours,
     volume_per_year, volume_basis, description)
  VALUES
    ('PROC-0003', 'Book a bulky waste collection',
     'Give a household its annual bulky waste collection, on a date it can meet.',
     'A resident books through the app, or rings the contact centre.',
     'The collection is scheduled, the resident is told what to put out and when, and the contractor collects it.',
     NULL, v_pos_coord,
     '450.22.05', 'Facilitative records of street cleaning, waste collections, and recycling', 'published', 24,
     current_date - interval '5 months', current_date + interval '19 months',
     'medium', 120, 48, 9800, 'Bookings, 2025/26',
     'High volume and low complexity. Mapped mainly so that the contact centre has one agreed answer to the questions residents actually ask.')
  RETURNING id INTO v_proc_waste;

  INSERT INTO process.version (process_id, version_no, state, map_kind, change_note, effective_from, published_at)
  VALUES (v_proc_waste, 1, 'published', 'current', 'Mapped with the contact centre, April 2026.',
          current_date - interval '5 months', now() - interval '5 months')
  RETURNING id INTO v_ver;

  INSERT INTO process.lane (version_id, name, kind, sort_order, external_party)
       VALUES (v_ver, 'Resident', 'customer', 10, 'Household') RETURNING id INTO v_lane_cust;
  INSERT INTO process.lane (version_id, name, kind, sort_order, system_name)
       VALUES (v_ver, 'LGERP waste bookings', 'system', 20, 'LGERP') RETURNING id INTO v_lane_sys;
  INSERT INTO process.lane (version_id, name, kind, sort_order)
       VALUES (v_ver, 'Waste contractor', 'external', 30) RETURNING id INTO v_lane_crew;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes, entity_code)
  VALUES (v_ver, v_lane_cust, 1, '1', 'Resident requests a collection', 'start', NULL, NULL, NULL, 'waste_booking') RETURNING id INTO s1;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, system_name, entity_code)
  VALUES (v_ver, v_lane_sys, 2, '2', 'Check the entitlement', 'system',
          'One collection per household per financial year, checked against the property rather than the person, so a new occupant is not refused for the previous occupant''s booking.',
          0, 1, 'LGERP', 'waste_booking') RETURNING id INTO s2;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes)
  VALUES (v_ver, v_lane_sys, 3, '3', 'Entitlement available?', 'decision', NULL, 0, 0) RETURNING id INTO s3;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description,
                            work_minutes, elapsed_minutes, is_value_add)
  VALUES (v_ver, v_lane_sys, 4, '4', 'Offer the paid option', 'task',
          'Explains the fee and the next available date, rather than simply refusing.', 2, 5, true) RETURNING id INTO s4;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes, entity_code)
  VALUES (v_ver, v_lane_sys, 5, '5', 'Confirm the date and what can go out', 'task',
          'Confirmation lists the accepted items, the limits, and the put-out time.', 2, 5, 'waste_booking') RETURNING id INTO s5;

  INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind, description, work_minutes, elapsed_minutes)
  VALUES (v_ver, v_lane_crew, 6, '6', 'Collect', 'end', NULL, 25, 20160) RETURNING id INTO s6;

  INSERT INTO process.transition (version_id, from_step_id, to_step_id, condition_label, is_default, sort_order) VALUES
    (v_ver, s1, s2, NULL, true, 10),
    (v_ver, s2, s3, NULL, true, 20),
    (v_ver, s3, s4, 'Already used this year', false, 30),
    (v_ver, s3, s5, 'Available', true, 40),
    (v_ver, s4, s5, 'Resident accepts the fee', true, 50),
    (v_ver, s5, s6, NULL, true, 60);

  INSERT INTO process.step_record (step_id, record_name, action, classification_number, entity_code, is_evidence, notes) VALUES
    (s5, 'Booking confirmation', 'created', '450.22.05', 'waste_booking', false,
     'Facilitative. Short retention, and deliberately not the same class as the waste facility operating records.'),
    (s6, 'Collection record', 'created', '450.22.05', 'waste_booking', true, NULL);

  INSERT INTO process.dependency (process_id, kind, name, provider, is_single_point, alternative, tolerance_hours) VALUES
    (v_proc_waste, 'supplier', 'Kerbside collection contractor', 'Contract W-2024-11', true,
     'None within the contract term.', 168),
    (v_proc_waste, 'system', 'LGERP waste bookings', 'Big Technology Consulting', false,
     'Bookings taken on a spreadsheet and loaded later.', 48);

  INSERT INTO process.process_link (process_id, entity_code, type_key, auto_start, notes)
  VALUES (v_proc_waste, 'waste_booking', NULL, false, NULL);

  /* Move the generators past what this seed has already used. Without this the
     first process a council creates is handed PROC-0001, which is taken, and
     the insert fails on the unique constraint with an error nobody can place.
     Only reached on a demonstration install, because on a clean one the whole
     block is stripped and the generators are untouched at 1. */
  UPDATE meta.sequence_generator SET next_value = 4 WHERE code = 'PROCESS'        AND next_value < 4;
  UPDATE meta.sequence_generator SET next_value = 2 WHERE code = 'PROCESS_REVIEW' AND next_value < 2;

END
$seed$;
-- @demo-end
