-- =============================================================================
-- Seed — People & Payroll suite demo data (idempotent). Builds on 0063.
-- =============================================================================

-- ---- pay rates (Local Government (State) Award — illustrative hourly rates) --
INSERT INTO property.pay_rate (grade, step, hourly_rate) VALUES
  ('Grade 5',1,36.10),('Grade 5',2,37.10),('Grade 5',3,38.10),('Grade 5',4,39.10),
  ('Grade 6',1,40.20),('Grade 6',2,41.30),('Grade 6',3,42.40),('Grade 6',4,43.50),
  ('Grade 8',1,47.00),('Grade 8',2,48.00),('Grade 8',3,49.00),('Grade 8',4,50.00),
  ('Grade 9',1,51.00),('Grade 9',2,52.00),('Grade 9',3,53.00),('Grade 9',4,54.00),
  ('Grade 12',1,62.00),('Grade 12',2,63.50),('Grade 12',3,65.00),('Grade 12',4,66.50),
  ('Senior',1,80.00),('SES',1,110.00)
ON CONFLICT (award, grade, step) DO NOTHING;

-- Public holidays used to be seeded here: three dates for 2026, which was three
-- of the thirteen a NSW council actually has, for one year. They now come from
-- db/seed/0090_public_holidays.sql, generated from the statutory rules in
-- apps/api/src/public-holidays/holiday-rules.ts and kept current by the
-- recompute. Migration 0202 adopts the three rows this file used to write on an
-- existing install, so nothing is duplicated and nothing is lost.

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- ---- an outdoor worker + timesheet (drives the payroll award example) --------
INSERT INTO property.position (position_number, title, org_unit_id, grade, step, cost_centre, employment_type)
SELECT 'P0500','Outdoor Worker', ou.id, 'Grade 5', 3, '2100', 'permanent'
FROM property.org_unit ou WHERE ou.code='U-INF'
ON CONFLICT (position_number) DO NOTHING;
UPDATE property.position p SET reports_to_id = d.id
FROM property.position d WHERE d.position_number='P0020' AND p.position_number='P0500' AND p.reports_to_id IS NULL;

INSERT INTO property.employee (employee_number, first_name, last_name, email, position_id, status, is_first_aider, super_fund)
SELECT 'E0500','Daniel','Cross','daniel.cross@demo.nsw.gov.au', p.id, 'active', true, 'AustralianSuper'
FROM property.position p WHERE p.position_number='P0500'
ON CONFLICT (employee_number) DO NOTHING;

-- Daniel's timesheet, week ending Sunday 2026-07-05 (real 2026 calendar;
-- minutes-from-midnight clock). Four weekdays (Tue–Fri) sit under 38h and stay
-- ordinary (incl. a long Friday), then a Saturday x1.5 and a Sunday x2 penalty.
-- Left as a DRAFT so the Time & Attendance and Payroll flows can submit it.
INSERT INTO property.timesheet (employee_id, week_ending, status)
SELECT e.id, DATE '2026-07-05', 'draft' FROM property.employee e WHERE e.employee_number='E0500'
ON CONFLICT (employee_id, week_ending) DO NOTHING;

INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min)
SELECT ts.id, v.d::date, v.s, v.e, v.b
FROM property.timesheet ts
JOIN property.employee em ON em.id=ts.employee_id AND em.employee_number='E0500' AND ts.week_ending=DATE '2026-07-05'
JOIN (VALUES
  ('2026-06-30', 475, 960, 30),   -- Tue 7:55–16:00  (7.58h ordinary)
  ('2026-07-01', 482, 965, 30),   -- Wed 8:02–16:05  (7.55h ordinary)
  ('2026-07-02', 470, 955, 30),   -- Thu 7:50–15:55  (7.58h ordinary)
  ('2026-07-03', 470, 1115, 30),  -- Fri 7:50–18:35  (10.25h long day, still ordinary)
  ('2026-07-04', 420, 846, 0),    -- Sat 7:00–14:06  (7.10h Saturday penalty x1.5)
  ('2026-07-05', 420, 780, 0)     -- Sun 7:00–13:00  (6.00h Sunday penalty x2)
) AS v(d, s, e, b) ON true
WHERE NOT EXISTS (SELECT 1 FROM property.timesheet_entry te WHERE te.timesheet_id=ts.id)
;

-- a fortnightly pay run covering that week
INSERT INTO property.pay_run (reference, period_start, period_end, status) VALUES
  ('PR-2026-14', DATE '2026-06-22', DATE '2026-07-05', 'draft')
ON CONFLICT (reference) DO NOTHING;

-- @demo-end

-- ---- HR form catalogue ------------------------------------------------------
INSERT INTO property.hr_form_type (code, name, description, category, routes_to, sort_order) VALUES
  ('leave','Leave request','Apply for annual, sick, carers or long service leave.','Leave','manager',1),
  ('timesheet_correction','Timesheet correction','Fix a clock-in/out or add a missed shift.','Time','payroll',2),
  ('change_details','Change of details','Update your address, bank, emergency contact.','Personal','hr',3),
  ('higher_duties','Higher duties','Request higher duties allowance for acting up.','Pay','manager',4),
  ('study','Study assistance','Apply for course fees and study leave.','Development','ld',5),
  ('flexible','Flexible work request','Request a change to your work pattern.','Wellbeing','manager',6),
  ('reimbursement','Reimbursement claim','Claim back approved out-of-pocket expenses.','Pay','manager',7),
  ('vehicle','Vehicle / plant booking','Book a pool car or item of plant.','Fleet','fleet',8)
ON CONFLICT (code) DO NOTHING;

-- ---- onboarding templates + a new starter -----------------------------------
INSERT INTO property.onboarding_task_template (phase, title, detail, sort_order) VALUES
  ('before','Employment contract signed','e-signed and countersigned',1),
  ('before','Tax file declaration & super choice','submitted to Payroll',2),
  ('before','Bank & personal details','captured via the new-starter portal',3),
  ('before','IT account & equipment','requested from Information Services',4),
  ('before','Desk & building access card','assigned to Facilities',5),
  ('day_one','Corporate induction','date, time and location booked',6),
  ('day_one','WHS induction & site safety','required before starting work',7),
  ('day_one','Policies to acknowledge','Code of Conduct, WHS, Privacy',8),
  ('first_week','Payroll & timesheet setup','award, grade & step confirmed',9),
  ('first_week','Manager 1:1 & probation goals','with the manager',10),
  ('first_week','Buddy introduction','meet your buddy',11)
ON CONFLICT DO NOTHING;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- New starter Jordan Ellis (hired into the Payroll Officer vacancy pipeline)
INSERT INTO property.employee (employee_number, first_name, last_name, email, status, start_date)
VALUES ('E0600','Jordan','Ellis','jordan.ellis@demo.nsw.gov.au','active', DATE '2026-07-21')
ON CONFLICT (employee_number) DO NOTHING;

INSERT INTO property.onboarding_case (employee_id, starts_on, status)
SELECT e.id, DATE '2026-07-21', 'active' FROM property.employee e WHERE e.employee_number='E0600'
  AND NOT EXISTS (SELECT 1 FROM property.onboarding_case oc WHERE oc.employee_id=e.id);

INSERT INTO property.onboarding_task (case_id, phase, title, detail, status, sort_order)
SELECT oc.id, tpl.phase, tpl.title, tpl.detail,
       CASE WHEN tpl.sort_order <= 3 THEN 'done' WHEN tpl.sort_order = 4 THEN 'doing' ELSE 'todo' END,
       tpl.sort_order
FROM property.onboarding_case oc
JOIN property.employee e ON e.id=oc.employee_id AND e.employee_number='E0600'
JOIN property.onboarding_task_template tpl ON true
WHERE NOT EXISTS (SELECT 1 FROM property.onboarding_task ot WHERE ot.case_id=oc.id);

-- ---- recruitment: the Payroll Officer requisition + applicants ---------------
INSERT INTO property.job_requisition (reference, title, position_id, org_unit_id, grade, employment_type, salary_min, salary_max, summary, about, status, closes_on)
SELECT 'JR-0001','Payroll Officer', p.id, ou.id, 'Grade 6', 'permanent', 85400, 92400,
       'Join a friendly finance team keeping Lane Cove running.',
       'You will process fortnightly pays, answer staff questions with care, and help get every pay right the first time.',
       'open', DATE '2026-07-25'
FROM property.position p JOIN property.org_unit ou ON ou.code='U-FIN'
WHERE p.position_number='P0111'
ON CONFLICT (reference) DO NOTHING;

INSERT INTO property.applicant (first_name, last_name, email, phone, right_to_work, source) VALUES
  ('Jordan','Ellis','jordan.ellis@email.com','0412 345 678','citizen','website'),
  ('Priya','Anand','priya.anand@email.com','0413 222 111','citizen','seek'),
  ('Marcus','Webb','marcus.webb@email.com','0400 987 654','visa_work','website')
ON CONFLICT DO NOTHING;

INSERT INTO property.application (reference, requisition_id, applicant_id, stage, rating)
SELECT v.ref, jr.id, a.id, v.stage, v.rating
FROM (VALUES
  ('APP-0001','jordan.ellis@email.com','offer',5),
  ('APP-0002','priya.anand@email.com','interview',4),
  ('APP-0003','marcus.webb@email.com','screening',3)
) AS v(ref, email, stage, rating)
JOIN property.applicant a ON a.email=v.email
JOIN property.job_requisition jr ON jr.reference='JR-0001'
ON CONFLICT (reference) DO NOTHING;

-- ---- performance: a mid-year cycle + Mai Kaur's review ----------------------
INSERT INTO property.perf_cycle (name, kind, status, opens_on, closes_on) VALUES
  ('FY26 Mid-year check-in','mid_year','open', DATE '2026-06-01', DATE '2026-07-31')
ON CONFLICT DO NOTHING;

INSERT INTO property.perf_review (cycle_id, employee_id, reviewer_position_id, status, overall_rating, manager_comment, self_comment, manager_signed_at)
SELECT cy.id, e.id, p.id, 'manager', 4.1,
       'Mai has driven real improvement in supplier payment times and led e-invoicing well. Focus next half on finishing the Cert IV.',
       'Proud of the e-invoicing rollout. Would like more exposure to month-end.',
       now()
FROM property.perf_cycle cy
JOIN property.employee e ON e.employee_number='E0112'
JOIN property.position p ON p.position_number='P0110'
WHERE cy.name='FY26 Mid-year check-in'
  AND NOT EXISTS (SELECT 1 FROM property.perf_review r WHERE r.employee_id=e.id AND r.cycle_id=cy.id);

INSERT INTO property.perf_goal (review_id, title, detail, progress, rating, sort_order)
SELECT r.id, v.title, v.detail, v.progress, v.rating, v.ord
FROM property.perf_review r
JOIN property.employee e ON e.id=r.employee_id AND e.employee_number='E0112'
JOIN (VALUES
  ('Reduce late supplier payments to under 2%','On track — currently 2.4%, down from 5.1%',78,4,1),
  ('Complete Certificate IV in Accounting','Two units remaining — council-funded',60,3,2),
  ('Lead the switch to e-invoicing','Delivered — 71% of suppliers onboarded',100,5,3)
) AS v(title, detail, progress, rating, ord) ON true
WHERE NOT EXISTS (SELECT 1 FROM property.perf_goal g WHERE g.review_id=r.id);

INSERT INTO property.perf_capability (review_id, name, rating, sort_order)
SELECT r.id, v.name, v.rating, v.ord
FROM property.perf_review r
JOIN property.employee e ON e.id=r.employee_id AND e.employee_number='E0112'
JOIN (VALUES ('Customer & community focus',4,1),('Accountability',4,2),('Teamwork & collaboration',5,3),('Continuous improvement',3,4))
  AS v(name, rating, ord) ON true
WHERE NOT EXISTS (SELECT 1 FROM property.perf_capability cap WHERE cap.review_id=r.id);

-- ---- salary review round for Finance ---------------------------------------
INSERT INTO property.salary_round (name, effective_on, budget_pool, org_unit_id, status)
SELECT 'FY27 Finance salary review', DATE '2026-07-01', 84000, ou.id, 'draft'
FROM property.org_unit ou WHERE ou.code='U-FIN'
ON CONFLICT DO NOTHING;

INSERT INTO property.salary_line (round_id, employee_id, current_salary, current_step, proposed_step, proposed_salary, increase, reason, note)
SELECT sr.id, e.id, v.cur, v.cstep, v.pstep, v.psal, v.inc, v.reason, v.note
FROM property.salary_round sr
JOIN (VALUES
  ('E0112',88100,2,3,91300,3200,'award_step',NULL),
  ('E0113',104500,4,4,107100,2600,'merit','Sustained high performance on finance systems.'),
  ('E0100',122300,3,3,122300,0,'none','At top of band.')
) AS v(emp, cur, cstep, pstep, psal, inc, reason, note) ON true
JOIN property.employee e ON e.employee_number=v.emp
WHERE sr.name='FY27 Finance salary review'
  AND NOT EXISTS (SELECT 1 FROM property.salary_line sl WHERE sl.round_id=sr.id AND sl.employee_id=e.id);

-- ---- WHS: Daniel's slip incident + corrective actions ----------------------
INSERT INTO property.whs_incident (reference, kind, occurred_at, location, description, reporter_employee_id, injured_employee_id, body_part, treatment, severity, notifiable, classification, status)
SELECT 'WHS-0001','injury', now() - interval '2 days', 'Depot — workshop bay 3',
       'Slipped on spilled hydraulic oil near the wash bay and twisted right ankle while carrying a toolbox.',
       rep.id, inj.id, 'Right ankle','First aid on site','medical', false, 'Slip / trip / fall','investigating'
FROM property.employee rep JOIN property.employee inj ON inj.employee_number='E0500'
WHERE rep.employee_number='E0110'
  AND NOT EXISTS (SELECT 1 FROM property.whs_incident w WHERE w.reference='WHS-0001');

INSERT INTO property.whs_action (incident_id, title, assigned_to, due_on, status)
SELECT w.id, v.title, v.who, v.due::date, v.st
FROM property.whs_incident w
JOIN (VALUES
  ('Clean up spill and inspect wash bay','WHS Coordinator', DATE '2026-07-06','done'),
  ('Install non-slip matting in bay 3','Facilities', DATE '2026-07-20','open')
) AS v(title, who, due, st) ON true
WHERE w.reference='WHS-0001'
  AND NOT EXISTS (SELECT 1 FROM property.whs_action a WHERE a.incident_id=w.id);

-- @demo-end
