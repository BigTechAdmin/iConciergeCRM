-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0147_contract_demo.sql — contracts an evaluator can actually manage.
--
-- 0146 ships the types, the checklists and the compliance list, which is what a
-- real council starts with. This adds three contracts so every screen in the
-- module has something on it: a construction contract in delivery with an
-- approved variation, a retention and a bank guarantee held; a services contract
-- about to expire so the dashboard has something to warn about; and a
-- professional services contract whose consultant's professional indemnity
-- certificate EXPIRED LAST MONTH, which is the case the compliance control exists
-- for and cannot be demonstrated with everything in order.
--
-- ==================== WHAT IS DELIBERATELY NOT DONE HERE ====================
--
-- NO CURRENT VALUE WRITTEN BY HAND. `current_value` is maintained by the trigger
-- in migration 0304 from the variation table, so the construction contract's
-- revised value below is whatever the approved variation makes it, not a figure
-- typed in beside it. That is the one thing this module is about, and a seed
-- that typed the answer in would be asserting it rather than demonstrating it.
--
-- NO APPROVAL REQUEST FOR THE APPROVED VARIATION. An approval is a real workflow
-- item in somebody's inbox; one seeded as already-decided would put a decision in
-- the trail with nobody's name against it. The approved variation below is
-- recorded as a cutover variation, which is what a council converting a contract
-- mid-flight actually has: the approval happened in the old system. The second
-- variation is left in DRAFT so an evaluator can submit it and watch it route.
--
-- NO CLOSED CONTRACT. Closure refuses while a required closure item is
-- outstanding, and a seeded closed contract would have to either skip that or
-- tick ten items nobody did. An evaluator closes one.
--
-- Idempotent, and dated relative to today rather than to a fixed year.
-- =============================================================================

DO $$
DECLARE
  v_const_type  uuid := (SELECT id FROM property.contract_type WHERE code='CONST');
  v_serv_type   uuid := (SELECT id FROM property.contract_type WHERE code='SERV');
  v_prof_type   uuid := (SELECT id FROM property.contract_type WHERE code='PROF');
  v_civil       uuid := (SELECT id FROM property.ap_creditor WHERE name LIKE 'Barunga Civil%');
  v_legal       uuid := (SELECT id FROM property.ap_creditor WHERE name LIKE 'McPherson Legal%');
  v_hire        uuid := (SELECT id FROM property.ap_creditor WHERE name LIKE 'Northern Tablelands%');
  v_job         uuid := (SELECT id FROM property.job WHERE job_number='J000001');
  v_grant       uuid := (SELECT id FROM property.grant_award WHERE reference='GR00001');
  v_gloria      uuid := (SELECT id FROM platform.app_user WHERE username='gloria');
  v_c1 uuid; v_c2 uuid; v_c3 uuid;
BEGIN
  IF v_const_type IS NULL OR v_civil IS NULL THEN RETURN; END IF;

  /* ---- 1. The construction contract, in delivery ------------------------
     Hung off the Bellevue Road job that 0141 already created, so the contract's
     financial position and the works cost on that job are the same money seen
     from two sides, which is the thing worth demonstrating. */
  SELECT id INTO v_c1 FROM property.procurement_contract WHERE contract_number = 'DEMO-C1';
  IF v_c1 IS NULL THEN
    INSERT INTO property.procurement_contract
      (contract_number, title, category, contract_type_id, contractor_creditor_id, contractor_name,
       value, estimated_value, start_date, end_date, status, procurement_status,
       awarded_date, description, owner_name, owner_email, job_id, grant_award_id,
       notice_days, practical_completion_date, created_by, updated_by)
    VALUES ('DEMO-C1', 'Bellevue Road rehabilitation, stage 2', 'Construction', v_const_type,
            v_civil, 'Barunga Civil Contractors',
            742000, 760000, current_date - interval '95 days', current_date + interval '115 days',
            'active', 'in_delivery', current_date - interval '110 days',
            'Pavement rehabilitation and kerb renewal between Poplar Avenue and the bridge approach, 1.4 km.',
            'D. Westbrook', 'works@demo.council.nsw.gov.au', v_job, v_grant,
            90, NULL, v_gloria, v_gloria)
    RETURNING id INTO v_c1;

    -- The planning checklist, instantiated from the type the way the service does.
    INSERT INTO property.contract_checklist_item
      (contract_id, phase, label, detail, is_required, sort_order, is_done, done_by, done_at, created_by)
    SELECT v_c1, cl.phase, cl.label, cl.detail, cl.is_required, cl.sort_order,
           -- Everything but the traffic control plan is done, so the screen shows
           -- both states and the closure refusal has something to refuse on.
           cl.phase = 'planning' AND cl.label NOT LIKE 'Site inductions%',
           CASE WHEN cl.phase = 'planning' AND cl.label NOT LIKE 'Site inductions%' THEN v_gloria END,
           CASE WHEN cl.phase = 'planning' AND cl.label NOT LIKE 'Site inductions%' THEN now() - interval '100 days' END,
           v_gloria
      FROM property.contract_type_checklist cl
     WHERE cl.contract_type_id = v_const_type
     ORDER BY cl.phase, cl.sort_order;

    -- Milestones, including two the council claims from the funding body.
    INSERT INTO property.contract_milestone
      (contract_id, kind, name, detail, due_date, value, grant_award_id, claim_due_date,
       state, completed_date, completed_by, sort_order, created_by)
    VALUES
      (v_c1, 'milestone', 'Site establishment and traffic control in place', NULL,
       current_date - interval '88 days', 48000, NULL, NULL, 'met', current_date - interval '86 days', v_gloria, 10, v_gloria),
      (v_c1, 'payment', 'Pavement excavation complete, 60 per cent', NULL,
       current_date - interval '40 days', 318000, v_grant, current_date - interval '25 days', 'met',
       current_date - interval '38 days', v_gloria, 20, v_gloria),
      (v_c1, 'review', 'Superintendent''s progress review', 'Monthly, on site.',
       current_date + interval '12 days', NULL, NULL, NULL, 'pending', NULL, NULL, 30, v_gloria),
      (v_c1, 'payment', 'Asphalt surfacing complete', NULL,
       current_date + interval '60 days', 260000, v_grant, current_date + interval '75 days', 'pending', NULL, NULL, 40, v_gloria),
      (v_c1, 'deliverable', 'Work as executed drawings and asset data', 'Required before practical completion.',
       current_date + interval '110 days', NULL, NULL, NULL, 'pending', NULL, NULL, 50, v_gloria);

    /* The variation that moves the contract's value. Recorded as approved at
       cutover: see the header on why there is no approval request behind it. */
    INSERT INTO property.contract_variation
      (contract_id, variation_number, kind, title, description, reason,
       value_change, time_change_days, revised_end_date, state,
       requested_by, requested_at, decided_at, decided_by, decision_note, created_by, updated_by)
    VALUES (v_c1, meta.next_sequence_value('CONTRACT_VARIATION_NUMBER'), 'scope',
            'Additional subsoil drainage, chainage 400 to 760',
            'Install 360 m of subsoil drainage and two pits where the subgrade was found saturated.',
            'Unforeseen ground conditions. Recorded at cutover; the Director approved it in the previous system on '
            || to_char(current_date - interval '52 days', 'DD Mon YYYY') || '.',
            64500, 21, current_date + interval '115 days', 'approved',
            v_gloria, now() - interval '56 days', now() - interval '52 days', v_gloria,
            'Approved under delegation. Funded from the project contingency.', v_gloria, v_gloria);

    -- And one left in draft, so an evaluator can submit it and watch it route.
    INSERT INTO property.contract_variation
      (contract_id, variation_number, kind, title, description, reason,
       value_change, time_change_days, state, requested_by, requested_at, created_by, updated_by)
    VALUES (v_c1, meta.next_sequence_value('CONTRACT_VARIATION_NUMBER'), 'cost',
            'Asphalt rise and fall adjustment',
            'Adjustment to the surfacing rate under the rise and fall clause, 2.8 per cent on the asphalt component.',
            'Bitumen index movement since tender close.',
            19300, 0, 'draft', v_gloria, now() - interval '3 days', v_gloria, v_gloria);

    -- What the council is holding, and when it has to give it back.
    INSERT INTO property.contract_security
      (contract_id, kind, reference, institution, amount, held_from, release_due, expiry_date, note, created_by, updated_by)
    VALUES
      (v_c1, 'retention', 'Retention, 5 per cent of progress payments', NULL,
       18300, current_date - interval '86 days', current_date + interval '480 days', NULL,
       'Half released at practical completion, half at the end of the defects liability period.', v_gloria, v_gloria),
      (v_c1, 'bank_guarantee', 'BG-441027', 'Regional Australia Bank',
       37100, current_date - interval '108 days', current_date + interval '200 days', current_date + interval '230 days',
       'Unconditional undertaking, 5 per cent of the contract sum. The original is in the safe at the administration building.',
       v_gloria, v_gloria);

    -- What has been said, including one non-compliance notice still open.
    INSERT INTO property.contract_communication
      (contract_id, happened_at, kind, direction, with_whom, subject, detail,
       is_non_compliance, response_due, officer, created_by, updated_by)
    VALUES
      (v_c1, now() - interval '70 days', 'site', 'internal', 'Site supervisor',
       'Weekly site walk', 'Progress consistent with the programme. Subgrade moisture noted at chainage 420.',
       false, NULL, 'D. Westbrook', v_gloria, v_gloria),
      (v_c1, now() - interval '54 days', 'email', 'in', 'Barunga Civil Contractors',
       'Variation request, subsoil drainage', 'Contractor''s pricing and methodology for the additional drainage.',
       false, NULL, 'D. Westbrook', v_gloria, v_gloria),
      (v_c1, now() - interval '9 days', 'notice', 'out', 'Barunga Civil Contractors',
       'Traffic control not in accordance with the approved plan',
       'Cones and signage on the southern approach did not match the approved traffic control plan on 2 occasions. '
       || 'Council requires written confirmation of corrective action and the name of the accredited person responsible.',
       true, current_date + interval '5 days', 'D. Westbrook', v_gloria, v_gloria);
  END IF;

  /* ---- 2. The services contract, about to expire -----------------------
     So the dashboard has a contract inside its notice period, which is the
     single most useful thing a contracts dashboard does. */
  SELECT id INTO v_c2 FROM property.procurement_contract WHERE contract_number = 'DEMO-C2';
  IF v_c2 IS NULL THEN
    INSERT INTO property.procurement_contract
      (contract_number, title, category, contract_type_id, contractor_creditor_id, contractor_name,
       value, start_date, end_date, status, procurement_status, awarded_date, description,
       owner_name, owner_email, notice_days, reporting_obligations, created_by, updated_by)
    VALUES ('DEMO-C2', 'Mowing and grounds maintenance, town parks', 'Services', v_serv_type,
            v_hire, 'Northern Tablelands Plant Hire',
            186000, current_date - interval '700 days', current_date + interval '38 days',
            'active', 'in_delivery', current_date - interval '720 days',
            'Scheduled mowing, edging and litter collection across eleven town reserves, on a three year term.',
            'K. Ngata', 'parks@demo.council.nsw.gov.au', 90,
            'Quarterly service level report to the Director Infrastructure, and an annual report to Council on the parks maintenance programme.',
            v_gloria, v_gloria)
    RETURNING id INTO v_c2;

    INSERT INTO property.contract_checklist_item
      (contract_id, phase, label, detail, is_required, sort_order, is_done, done_by, done_at, created_by)
    SELECT v_c2, cl.phase, cl.label, cl.detail, cl.is_required, cl.sort_order,
           cl.phase = 'planning', CASE WHEN cl.phase = 'planning' THEN v_gloria END,
           CASE WHEN cl.phase = 'planning' THEN now() - interval '715 days' END, v_gloria
      FROM property.contract_type_checklist cl
     WHERE cl.contract_type_id = v_serv_type;

    INSERT INTO property.contract_milestone
      (contract_id, kind, name, detail, due_date, state, notice_days, sort_order, created_by)
    VALUES
      (v_c2, 'notification', 'Notify the contractor whether the term will be extended',
       'The agreement requires 60 days written notice either way. Missing this date extends the contract by default.',
       current_date + interval '8 days', 'pending', 14, 10, v_gloria),
      (v_c2, 'review', 'Final service level review before the term ends', NULL,
       current_date + interval '20 days', 'pending', NULL, 20, v_gloria);

    INSERT INTO property.contract_communication
      (contract_id, happened_at, kind, direction, with_whom, subject, detail, officer, created_by, updated_by)
    VALUES (v_c2, now() - interval '30 days', 'meeting', 'internal', 'Parks coordinator',
            'Quarterly service level review',
            'Eleven of eleven reserves within the mowing cycle. Two complaints about edging, both rectified within the response time.',
            'K. Ngata', v_gloria, v_gloria);
  END IF;

  /* ---- 3. The professional services contract, with a lapsed certificate --
     The case the compliance control exists for. Everything in order
     demonstrates nothing. */
  SELECT id INTO v_c3 FROM property.procurement_contract WHERE contract_number = 'DEMO-C3';
  IF v_c3 IS NULL AND v_legal IS NOT NULL THEN
    INSERT INTO property.procurement_contract
      (contract_number, title, category, contract_type_id, contractor_creditor_id, contractor_name,
       value, start_date, end_date, status, procurement_status, awarded_date, description,
       owner_name, owner_email, notice_days, created_by, updated_by)
    VALUES ('DEMO-C3', 'Legal services panel, planning and property', 'Professional services', v_prof_type,
            v_legal, 'McPherson Legal',
            90000, current_date - interval '200 days', current_date + interval '530 days',
            'active', 'in_delivery', current_date - interval '210 days',
            'Panel appointment for planning and property advice, drawn down as required against agreed hourly rates.',
            'A. Farrelly', 'governance@demo.council.nsw.gov.au', 60, v_gloria, v_gloria)
    RETURNING id INTO v_c3;

    INSERT INTO property.contract_checklist_item
      (contract_id, phase, label, detail, is_required, sort_order, is_done, done_by, done_at, created_by)
    SELECT v_c3, cl.phase, cl.label, cl.detail, cl.is_required, cl.sort_order,
           cl.phase = 'planning', CASE WHEN cl.phase = 'planning' THEN v_gloria END,
           CASE WHEN cl.phase = 'planning' THEN now() - interval '205 days' END, v_gloria
      FROM property.contract_type_checklist cl
     WHERE cl.contract_type_id = v_prof_type;
  END IF;

  /* ---- 4. The compliance documents ------------------------------------
     Three current, one expiring inside the notice period, one EXPIRED, and one
     mandatory requirement with no document at all against the plant hire
     company. That last one is the case a product that only reports on documents
     it holds cannot see. */
  INSERT INTO property.contractor_compliance_doc
    (creditor_id, requirement_id, contract_id, name, reference, issuer, issued_date, expiry_date, cover_amount, note, created_by, updated_by)
  SELECT v.creditor, r.id, v.contract, v.name, v.ref, v.issuer, v.issued, v.expiry, v.cover, v.note, v_gloria, v_gloria
    FROM (VALUES
      -- Civil contractor: in order, with the works policy against the contract.
      (v_civil, 'PLI',   NULL::uuid, 'Public liability, $20 million', 'PL-884210', 'Allianz Australia',
       current_date - interval '120 days', current_date + interval '245 days', 20000000::numeric, NULL),
      (v_civil, 'WC',    NULL::uuid, 'Workers compensation', 'WC-2210934', 'icare NSW',
       current_date - interval '120 days', current_date + interval '245 days', NULL::numeric, NULL),
      (v_civil, 'WORKS', v_c1,       'Contract works, Bellevue Road stage 2', 'CW-55102', 'QBE Insurance',
       current_date - interval '110 days', current_date + interval '140 days', 900000::numeric,
       'Specific to this project, which is why it is held against the contract rather than the contractor.'),
      (v_civil, 'WHS',   v_c1,       'Work health and safety management plan', 'WHS plan rev 3', NULL,
       current_date - interval '105 days', current_date + interval '260 days', NULL::numeric,
       'Reviewed by the council''s WHS coordinator on receipt.'),
      -- Plant hire: public liability expiring inside the notice period, and NO
      -- workers compensation document at all.
      (v_hire,  'PLI',   NULL::uuid, 'Public liability, $10 million', 'PL-337761', 'CGU Insurance',
       current_date - interval '345 days', current_date + interval '18 days', 10000000::numeric, NULL),
      -- Legal panel: professional indemnity EXPIRED LAST MONTH.
      (v_legal, 'PI',    NULL::uuid, 'Professional indemnity, $10 million', 'PI-120884', 'Lawcover',
       current_date - interval '400 days', current_date - interval '32 days', 10000000::numeric, NULL),
      (v_legal, 'PLI',   NULL::uuid, 'Public liability, $20 million', 'PL-120885', 'Lawcover',
       current_date - interval '35 days', current_date + interval '330 days', 20000000::numeric, NULL)
    ) AS v(creditor, req_code, contract, name, ref, issuer, issued, expiry, cover, note)
    JOIN property.compliance_requirement r ON r.code = v.req_code
   WHERE v.creditor IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM property.contractor_compliance_doc d
                      WHERE d.creditor_id = v.creditor AND d.reference = v.ref);

  /* ---- 5. One performance score and one lesson ------------------------- */
  INSERT INTO property.contractor_performance
    (creditor_id, contract_id, period_end, quality, timeliness, safety, cost_control, communication,
     overall, would_engage_again, comment, scored_by, scored_at, created_by, updated_by)
  SELECT v_civil, v_c1, current_date - interval '30 days', 4, 4, 3, 4, 5, 4.0, true,
         'Good quality of work and straightforward to deal with. Traffic control has needed chasing twice and '
         || 'is the one thing to tighten in the next contract: ask for the accredited person by name at the '
         || 'pre-start meeting rather than at the first failure.',
         v_gloria, now() - interval '30 days', v_gloria, v_gloria
   WHERE v_c1 IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM property.contractor_performance p WHERE p.contract_id = v_c1);

  INSERT INTO property.contract_lesson
    (contract_id, contract_type_id, category, title, what_happened, what_to_change,
     changes_template, recorded_by, created_by, updated_by)
  SELECT v_c1, v_const_type, 'scope',
         'Subgrade moisture was not investigated before the contract went out',
         'Geotechnical investigation covered the pavement but not the subgrade drainage, and saturated subgrade was '
         || 'found at chainage 400. The variation was 8.7 per cent of the contract sum and 21 days.',
         'On a rehabilitation contract, include subsoil drainage as a provisional sum in the schedule rather than '
         || 'leaving it to a variation. A provisional sum that is not used costs nothing; a variation costs the '
         || 'contractor''s margin on the day and a Director''s time.',
         true, v_gloria, v_gloria, v_gloria
   WHERE v_c1 IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM property.contract_lesson l WHERE l.contract_id = v_c1);
END $$;
-- @demo-end
