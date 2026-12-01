-- =============================================================================
-- 0172  WA PLANNING AND BUILDING APPLICATION TYPES (WP14.12)
--
-- Added for every council and switched on only for a WA one, by
-- property.apply_planning_jurisdiction (migration 0343), which runs here and
-- again whenever the council's state is changed in Council Identity.
--
-- Timeframes, as a council should verify against the current legislation
-- before go-live:
--   Development approval  Planning and Development (Local Planning Schemes)
--                         Regulations 2015, Schedule 2 (deemed provisions):
--                         60 days, or 90 days if the application is advertised;
--                         an application not decided in time may be treated as
--                         refused, and the applicant may seek review by the SAT.
--   Building permits      Building Act 2011 and Building Regulations 2012: a
--                         certified application in 10 business days, an
--                         uncertified one (class 1a and 10 only) in 25.
--   Demolition permit, occupancy permit, building approval certificate:
--                         10 business days.
-- =============================================================================
INSERT INTO property.da_application_type
  (code, prefix, name, category, statutory_days, notification_required, notification_days, requires_owner_consent, default_fee,
   description, sort_order, is_active, jurisdiction, days_basis, advertised_days, legislation, deemed_refusal)
VALUES
  ('WA-DA',  'DA',  'Development Approval', 'development', 60, false, 14, true, 0,
   'Application for development approval under a local planning scheme. 60 days, or 90 days once advertised.', 110, false, 'WA', 'calendar', 90,
   'Planning and Development Act 2005 (WA); Planning and Development (Local Planning Schemes) Regulations 2015, Sch 2', true),
  ('WA-BPC', 'BP',  'Building Permit (certified)', 'construction', 10, false, 0, true, 0,
   'Application with a certificate of design compliance from a registered building surveyor.', 120, false, 'WA', 'business', NULL,
   'Building Act 2011 (WA); Building Regulations 2012 (WA)', false),
  ('WA-BPU', 'BP',  'Building Permit (uncertified)', 'construction', 25, false, 0, true, 0,
   'Application assessed by the permit authority''s own building surveyor. Class 1a and class 10 buildings only.', 130, false, 'WA', 'business', NULL,
   'Building Act 2011 (WA); Building Regulations 2012 (WA)', false),
  ('WA-DEM', 'DM',  'Demolition Permit', 'construction', 10, false, 0, true, 0,
   'Permit to demolish a building or incidental structure.', 140, false, 'WA', 'business', NULL,
   'Building Act 2011 (WA); Building Regulations 2012 (WA)', false),
  ('WA-OP',  'OP',  'Occupancy Permit', 'occupation', 10, false, 0, false, 0,
   'Permit to occupy a completed building, or part of one, including a strata occupancy permit.', 150, false, 'WA', 'business', NULL,
   'Building Act 2011 (WA); Building Regulations 2012 (WA)', false),
  ('WA-BAC', 'BAC', 'Building Approval Certificate', 'occupation', 10, false, 0, true, 0,
   'Certificate for building work done without a permit, or for an existing building, including a strata building approval certificate.', 160, false, 'WA', 'business', NULL,
   'Building Act 2011 (WA); Building Regulations 2012 (WA)', false)
ON CONFLICT (code) DO NOTHING;

/* Seed 0039 inserted the NSW types after migration 0343 had already run, so
   they are named here as NSW law too. */
UPDATE property.da_application_type SET jurisdiction = 'NSW',
       legislation = COALESCE(legislation, CASE code
         WHEN 'S68' THEN 'Local Government Act 1993 (NSW) s 68'
         ELSE 'Environmental Planning and Assessment Act 1979 (NSW)' END)
 WHERE code IN ('DA', 'CDC', 'CC', 'OC', 'SC', 'S68', 'MOD') AND jurisdiction IS NULL;

SELECT property.apply_planning_jurisdiction((SELECT jurisdiction FROM platform.council ORDER BY code LIMIT 1));
