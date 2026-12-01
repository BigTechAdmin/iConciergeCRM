-- =============================================================================
-- 0043_asset_management.sql  —  strategic-asset-management demo data.
--
-- Sets the strategic fields on the seeded assets (criticality, target condition,
-- required/actual maintenance, backlog), builds a short condition-assessment
-- history, a forward works program, levels of service and an Asset Management
-- Plan per major class — so the SAM screens show real figures. Idempotent.
-- =============================================================================

-- Flag the buildings-&-infrastructure classes (asset classes are seeded after the
-- migration ran, so the flag is set here for Special Schedule 7 / the IP&R ratios).
UPDATE property.asset_class SET is_infrastructure = true
  WHERE code IN ('BUILD','ROADS','FOOTPATH','STORM','WATER','SEWER','OPENSPACE','BRIDGE');

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
DO $$
DECLARE
  aBuild uuid; aRoad uuid; aBridge uuid; aGrader uuid; aLand uuid;
  clBuild uuid; clRoad uuid; clLand uuid; clPlant uuid;
  thisYear int := 2026;
BEGIN
  IF EXISTS (SELECT 1 FROM property.asset_condition_assessment) THEN RETURN; END IF;
  SELECT id INTO aBuild  FROM property.asset WHERE name='Council Administration Building';
  SELECT id INTO aRoad   FROM property.asset WHERE name='Main Street Reconstruction';
  SELECT id INTO aBridge FROM property.asset WHERE name='Kellerton Bridge';
  SELECT id INTO aGrader FROM property.asset WHERE name ILIKE 'Grader%';
  SELECT id INTO aLand   FROM property.asset WHERE name='Civic Park Land';
  SELECT id INTO clBuild FROM property.asset_class WHERE code='BUILD';
  SELECT id INTO clRoad  FROM property.asset_class WHERE code='ROADS';
  SELECT id INTO clLand  FROM property.asset_class WHERE code='LAND';
  SELECT id INTO clPlant FROM property.asset_class WHERE code='PLANT';
  IF aBuild IS NULL THEN RETURN; END IF;

  -- strategic fields on the assets
  UPDATE property.asset SET criticality=4, target_condition=2, required_annual_maintenance=84000, actual_annual_maintenance=72000, cost_to_satisfactory=120000, assessed_remaining_life=28, last_assessed_date=DATE '2024-05-01' WHERE id=aBuild;
  UPDATE property.asset SET criticality=4, target_condition=2, required_annual_maintenance=45000, actual_annual_maintenance=41000, cost_to_satisfactory=0,      assessed_remaining_life=50, last_assessed_date=DATE '2023-09-01' WHERE id=aRoad;
  UPDATE property.asset SET criticality=5, target_condition=2, required_annual_maintenance=30000, actual_annual_maintenance=18000, cost_to_satisfactory=220000, assessed_remaining_life=42, last_assessed_date=DATE '2026-03-15' WHERE id=aBridge;
  UPDATE property.asset SET criticality=3, target_condition=2, required_annual_maintenance=12000, actual_annual_maintenance=12000, cost_to_satisfactory=0,      assessed_remaining_life=6,  last_assessed_date=DATE '2025-09-01' WHERE id=aGrader;
  UPDATE property.asset SET criticality=2, target_condition=1, required_annual_maintenance=6000,  actual_annual_maintenance=6000,  cost_to_satisfactory=0 WHERE id=aLand;

  -- condition-assessment history (deterioration over time)
  INSERT INTO property.asset_condition_assessment (asset_id, assessment_date, condition, method, assessor, remaining_life_years, cost_to_satisfactory, notes) VALUES
    (aBuild,  DATE '2020-05-01', 1, 'visual',   'Manager Buildings', 32, 0,      'New-condition inspection.'),
    (aBuild,  DATE '2024-05-01', 2, 'detailed', 'Consulting Engineer', 28, 120000, 'Roof and HVAC nearing end of life.'),
    (aRoad,   DATE '2023-09-01', 2, 'visual',   'Manager Works', 50, 0, 'Pavement in good condition.'),
    (aBridge, DATE '2018-02-10', 2, 'detailed', 'Bridge Engineer', 55, 0, 'Sound structure.'),
    (aBridge, DATE '2022-04-05', 3, 'detailed', 'Bridge Engineer', 48, 90000, 'Spalling to deck soffit noted.'),
    (aBridge, DATE '2026-03-15', 3, 'detailed', 'Bridge Engineer', 42, 220000, 'Deck rehabilitation required within 2 years.'),
    (aGrader, DATE '2025-09-01', 2, 'visual',   'Fleet Officer', 6, 0, 'Serviceable; scheduled replacement in 5–6 years.');

  -- forward works program
  INSERT INTO property.asset_works_program (asset_id, class_id, work_type, title, planned_year, estimated_cost, funding_source, priority, status, notes) VALUES
    (aBridge, clRoad,  'renewal',     'Kellerton Bridge deck rehabilitation', 2027, 220000, 'grant',           1, 'funded',     'Fixing Local Roads grant approved.'),
    (aBuild,  clBuild, 'upgrade',     'Admin building HVAC replacement',      2027, 150000, 'reserve',         3, 'proposed',   'End-of-life mechanical services.'),
    (aRoad,   clRoad,  'renewal',     'Main Street pavement resheet',         2029, 380000, 'general_revenue', 2, 'proposed',   NULL),
    (aGrader, clPlant, 'renewal',     'Grader replacement (plant)',           2031, 520000, 'reserve',         2, 'programmed', 'Per fleet replacement schedule.'),
    (NULL,    clRoad,  'maintenance', 'Annual rural reseal program',          2027,  90000, 'general_revenue', 2, 'funded',     'Ongoing preventive maintenance.');

  -- levels of service
  INSERT INTO property.asset_service_level (class_id, measure, category, target, actual, unit, is_met, sort_order) VALUES
    (clRoad,  'Sealed road roughness',            'technical', '< 4.2', '4.5', 'IRI',  false, 10),
    (clRoad,  'Pothole repair response (urban)',  'community', '5',     '6',   'days', false, 20),
    (clRoad,  'Network in satisfactory condition','technical', '>= 90%','92%', '%',    true,  30),
    (clBuild, 'Buildings at/above target condition','technical','>= 90%','88%','%',   false, 10),
    (clBuild, 'Reactive repair response',         'community', '3',     '3',   'days', true,  20);

  -- Asset Management Plans (register)
  INSERT INTO property.asset_management_plan (class_id, name, version, horizon_years, status, adopted_date, review_date, objectives) VALUES
    (clBuild, 'Buildings Asset Management Plan',        'v2.0', 10, 'adopted',      DATE '2023-06-30', DATE '2027-06-30', 'Maintain civic buildings at or above condition 2 within available funding.'),
    (clRoad,  'Roads & Transport Asset Management Plan','v3.1', 10, 'adopted',      DATE '2024-06-30', DATE '2028-06-30', 'Sustainable renewal of the sealed and unsealed road network and bridges.'),
    (clLand,  'Open Space & Land Asset Management Plan','v1.0', 10, 'under_review', NULL,              DATE '2026-12-31', 'Preserve and enhance recreational land assets.');
END $$;

-- @demo-end
