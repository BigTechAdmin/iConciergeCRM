-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- Seed — People & Payroll demo organisation (idempotent)
-- A realistic council org chart so the Organisation & Approvals screens have
-- something to show out of the box. Safe to re-run: every insert is guarded.
-- =============================================================================

-- ---- org units --------------------------------------------------------------
INSERT INTO property.org_unit (code, name, kind, cost_centre, sort_order) VALUES
  ('U-EXEC', 'Executive',                'executive',   '1000', 0),
  ('U-COR',  'Corporate Services',       'directorate', '1400', 1),
  ('U-INF',  'Infrastructure',           'directorate', '2000', 2),
  ('U-COM',  'Community',                'directorate', '3000', 3),
  ('U-ENV',  'Environment & Planning',   'directorate', '4000', 4),
  ('U-FIN',  'Finance',                  'branch',      '1420', 10),
  ('U-PC',   'People & Culture',         'branch',      '1450', 11),
  ('U-IS',   'Information Services',      'branch',      '1470', 12)
ON CONFLICT (code) DO NOTHING;

UPDATE property.org_unit u SET parent_id = p.id
FROM (VALUES
  ('U-COR','U-EXEC'),('U-INF','U-EXEC'),('U-COM','U-EXEC'),('U-ENV','U-EXEC'),
  ('U-FIN','U-COR'),('U-PC','U-COR'),('U-IS','U-COR')
) AS m(child, parent)
JOIN property.org_unit p ON p.code = m.parent
WHERE u.code = m.child AND u.parent_id IS NULL;

-- ---- positions --------------------------------------------------------------
INSERT INTO property.position
  (position_number, title, org_unit_id, grade, step, cost_centre, is_manager,
   purchase_limit, approves_leave, approves_timesheets)
SELECT v.num, v.title, ou.id, v.grade, v.step, ou.cost_centre, v.mgr, v.plimit, v.aleave, v.atime
FROM (VALUES
  ('P0001','General Manager',              'U-EXEC','SES',   NULL, true,  500000, true,  false),
  ('P0010','Director Corporate Services',  'U-COR', 'Senior',NULL, true,  200000, true,  false),
  ('P0020','Director Infrastructure',      'U-INF', 'Senior',NULL, true,  200000, true,  false),
  ('P0030','Director Community',           'U-COM', 'Senior',NULL, true,  200000, true,  false),
  ('P0040','Director Environment & Planning','U-ENV','Senior',NULL,true,  200000, true,  false),
  ('P0100','Manager Finance',              'U-FIN', 'Grade 12', 3, true,  100000, true,  false),
  ('P0110','Coordinator Payroll',          'U-FIN', 'Grade 9',  4, true,  20000,  true,  true),
  ('P0111','Payroll Officer',              'U-FIN', 'Grade 6',  1, false, 0,      false, false),
  ('P0112','Accounts Payable Officer',     'U-FIN', 'Grade 6',  2, false, 5000,   false, false),
  ('P0113','Finance Systems Officer',      'U-FIN', 'Grade 8',  4, false, 5000,   false, false),
  ('P0200','Manager People & Culture',     'U-PC',  'Grade 12', 2, true,  100000, true,  false),
  ('P0300','Manager Information Services',  'U-IS',  'Grade 12', 4, true,  100000, true,  false)
) AS v(num, title, unit, grade, step, mgr, plimit, aleave, atime)
JOIN property.org_unit ou ON ou.code = v.unit
ON CONFLICT (position_number) DO NOTHING;

-- reports-to lines (second pass; parents now exist)
UPDATE property.position p SET reports_to_id = mgr.id
FROM (VALUES
  ('P0010','P0001'),('P0020','P0001'),('P0030','P0001'),('P0040','P0001'),
  ('P0100','P0010'),('P0200','P0010'),('P0300','P0010'),
  ('P0110','P0100'),('P0111','P0110'),('P0112','P0110'),('P0113','P0100')
) AS m(child, parent)
JOIN property.position mgr ON mgr.position_number = m.parent
WHERE p.position_number = m.child AND p.reports_to_id IS NULL;

-- acting delegate: when the Coordinator Payroll is away, approvals route to Manager Finance
UPDATE property.position p SET acting_delegate_position_id = mf.id
FROM property.position mf WHERE mf.position_number = 'P0100'
  AND p.position_number = 'P0110' AND p.acting_delegate_position_id IS NULL;

-- manager of each unit
UPDATE property.org_unit u SET manager_position_id = pos.id
FROM (VALUES
  ('U-EXEC','P0001'),('U-COR','P0010'),('U-INF','P0020'),('U-COM','P0030'),('U-ENV','P0040'),
  ('U-FIN','P0100'),('U-PC','P0200'),('U-IS','P0300')
) AS m(unit, pos)
JOIN property.position pos ON pos.position_number = m.pos
WHERE u.code = m.unit AND u.manager_position_id IS NULL;

-- ---- employees (incumbents) -------------------------------------------------
-- P0111 Payroll Officer is deliberately left with no incumbent (a vacancy).
INSERT INTO property.employee (employee_number, first_name, last_name, email, position_id, status)
SELECT v.num, v.first, v.last, v.email, pos.id, 'active'
FROM (VALUES
  ('E0001','Robert','Delgado','robert.delgado@demo.nsw.gov.au','P0001'),
  ('E0010','Helen','Marsh','helen.marsh@demo.nsw.gov.au','P0010'),
  ('E0020','Peter','Vasquez','peter.vasquez@demo.nsw.gov.au','P0020'),
  ('E0030','Aroha','Ngata','aroha.ngata@demo.nsw.gov.au','P0030'),
  ('E0040','James','Fields','james.fields@demo.nsw.gov.au','P0040'),
  ('E0100','Angela','Rowe','angela.rowe@demo.nsw.gov.au','P0100'),
  ('E0110','Tomas','Leung','tomas.leung@demo.nsw.gov.au','P0110'),
  ('E0112','Mai','Kaur','mai.kaur@demo.nsw.gov.au','P0112'),
  ('E0113','Sam','Patel','sam.patel@demo.nsw.gov.au','P0113'),
  ('E0200','Sarah','Whitfield','sarah.whitfield@demo.nsw.gov.au','P0200'),
  ('E0300','David','Okoro','david.okoro@demo.nsw.gov.au','P0300')
) AS v(num, first, last, email, posnum)
JOIN property.position pos ON pos.position_number = v.posnum
ON CONFLICT (employee_number) DO NOTHING;

-- Link the demo admin (gloria) to the Coordinator Payroll incumbent so the
-- "My approvals" inbox is populated for whoever is signed in as the demo admin.
UPDATE property.employee e SET app_user_id = u.id
FROM platform.app_user u
WHERE u.username = 'gloria' AND e.employee_number = 'E0110' AND e.app_user_id IS NULL;

-- ---- approval requests (pending) --------------------------------------------
INSERT INTO property.approval_request
  (reference, kind, title, detail, amount, requester_employee_id, approver_position_id, status, due_at)
SELECT v.ref, v.kind, v.title, v.detail, v.amount, req.id, appr.id, 'pending', now() + (v.due_days || ' days')::interval
FROM (VALUES
  ('APR-0001','leave','Annual leave — Mai Kaur','Mon 14 Jul – Fri 18 Jul (5 days) · balance after 7.5 days', NULL,       'E0112','P0110', 2),
  ('APR-0002','purchase','Office & kitchen supplies','Officeworks · cost centre 1420 Payroll',                 1240.00,    'E0112','P0110', 1),
  ('APR-0003','higher_duties','Higher duties — Sam Patel','Acting Coordinator Payroll 21 Jul – 1 Aug',          NULL,       'E0113','P0110', 3),
  ('APR-0004','timesheet','Timesheet — week ending 5 Jul','3 timesheets include award-flagged overtime',        NULL,       'E0112','P0110', 1),
  ('APR-0005','recruitment','Recruitment offer — Payroll Officer','Jordan Ellis · $92,400 (Grade 6, Step 3)',    92400.00,   'E0100','P0001', 4)
) AS v(ref, kind, title, detail, amount, reqnum, apprnum, due_days)
JOIN property.employee req ON req.employee_number = v.reqnum
JOIN property.position appr ON appr.position_number = v.apprnum
ON CONFLICT (reference) DO NOTHING;

-- ---- documents (metadata only in the seed; binaries uploaded via the app) ---
INSERT INTO property.hr_document (entity_code, record_id, doc_type, filename, content_type, is_verified, uploaded_name)
SELECT 'position', p.id, 'position_description', 'Position description v3.pdf', 'application/pdf', true, 'Priya Nair'
FROM property.position p WHERE p.position_number = 'P0110'
  AND NOT EXISTS (SELECT 1 FROM property.hr_document d WHERE d.entity_code='position' AND d.record_id=p.id AND d.filename='Position description v3.pdf');

INSERT INTO property.hr_document (entity_code, record_id, doc_type, filename, content_type, is_verified, uploaded_name)
SELECT 'position', p.id, 'delegation', 'Delegation instrument.pdf', 'application/pdf', true, 'General Manager'
FROM property.position p WHERE p.position_number = 'P0110'
  AND NOT EXISTS (SELECT 1 FROM property.hr_document d WHERE d.entity_code='position' AND d.record_id=p.id AND d.filename='Delegation instrument.pdf');

INSERT INTO property.hr_document (entity_code, record_id, doc_type, filename, content_type, uploaded_name)
SELECT 'approval', a.id, 'quote', 'quote-officeworks.pdf', 'application/pdf', 'Mai Kaur'
FROM property.approval_request a WHERE a.reference = 'APR-0002'
  AND NOT EXISTS (SELECT 1 FROM property.hr_document d WHERE d.entity_code='approval' AND d.record_id=a.id);
-- @demo-end
