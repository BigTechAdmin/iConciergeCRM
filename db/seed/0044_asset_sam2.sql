-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0044_asset_sam2.sql  —  demo data for strategic-asset-management phase 2.
--
-- Adds spatial coordinates, per-class deterioration models, a couple of work
-- orders, a work-in-progress asset (with an opening WIP journal so the register
-- reconciles), and the full IP&R narrative on the seeded Asset Management Plans.
-- Idempotent.
-- =============================================================================

DO $$
DECLARE
  aBuild uuid; aRoad uuid; aBridge uuid; aGrader uuid; aLand uuid; aWip uuid;
  clBuild uuid; clRoad uuid; fy uuid; ynm text; jid uuid; wip uuid; surplus uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM property.asset_deterioration_model) THEN RETURN; END IF;
  SELECT id INTO aBuild  FROM property.asset WHERE name='Council Administration Building';
  SELECT id INTO aRoad   FROM property.asset WHERE name='Main Street Reconstruction';
  SELECT id INTO aBridge FROM property.asset WHERE name='Kellerton Bridge';
  SELECT id INTO aGrader FROM property.asset WHERE name ILIKE 'Grader%';
  SELECT id INTO aLand   FROM property.asset WHERE name='Civic Park Land';
  SELECT id INTO clBuild FROM property.asset_class WHERE code='BUILD';
  SELECT id INTO clRoad  FROM property.asset_class WHERE code='ROADS';
  IF aBuild IS NULL THEN RETURN; END IF;

  -- spatial location (Armidale NSW)
  UPDATE property.asset SET latitude=-30.5122, longitude=151.6655 WHERE id=aBuild;
  UPDATE property.asset SET latitude=-30.5135, longitude=151.6668 WHERE id=aRoad;
  UPDATE property.asset SET latitude=-30.4988, longitude=151.7042 WHERE id=aBridge;
  UPDATE property.asset SET latitude=-30.5169, longitude=151.6549 WHERE id=aGrader;
  UPDATE property.asset SET latitude=-30.5101, longitude=151.6702 WHERE id=aLand;

  -- deterioration models (renewal triggered at condition 4)
  INSERT INTO property.asset_deterioration_model (class_id, intervention_condition, notes) VALUES
    (clBuild, 4, 'Straight-line condition decline; renewal at condition 4.'),
    (clRoad,  4, 'Sealed pavement decline; treat at condition 4 before failure.');

  -- work orders
  INSERT INTO property.asset_work_order (wo_number, asset_id, wo_type, description, priority, status, raised_date, due_date, assigned_to, estimated_cost) VALUES
    (meta.next_sequence_value('WORK_ORDER_NUMBER'), aBridge, 'reactive', 'Repair spalling to bridge deck soffit', 2, 'in_progress', current_date - 6, current_date + 8, 'Works Crew A', 15000),
    (meta.next_sequence_value('WORK_ORDER_NUMBER'), aBuild,  'planned',  'Annual HVAC service and filter replacement', 3, 'raised', current_date - 2, current_date + 20, 'Building Services', 8000);

  -- a work-in-progress asset with an opening WIP journal (Dr 1450 / Cr surplus)
  INSERT INTO property.asset (asset_number, name, description, class_id, cost_centre_id, location, status,
       acquisition_date, acquisition_cost, residual_value, useful_life_years, accumulated_depreciation, fair_value, condition, responsible_officer, latitude, longitude)
    SELECT 'AST' || lpad((100900)::text,6,'0'), 'Library Extension (under construction)', 'New wing — construction in progress', clBuild,
           (SELECT cost_centre_id FROM property.asset_class WHERE code='BUILD'), 'Faulkner St, Armidale', 'under_construction',
           NULL, 340000, 0, NULL, 0, 340000, NULL, 'Manager Buildings', -30.5118, 151.6689
    RETURNING id INTO aWip;

  SELECT id, code INTO fy, ynm FROM property.financial_year WHERE is_current LIMIT 1;
  IF fy IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.gl_journal WHERE source='asset-wip-opening') THEN
    SELECT id INTO wip     FROM property.gl_account WHERE code='1450';
    SELECT id INTO surplus FROM property.gl_account WHERE code='3100';
    INSERT INTO property.gl_journal (journal_number, journal_date, financial_year_id, period_code, period_no, source, journal_type, status, narration, total_debit, total_credit, posted_by)
      SELECT 'OPEN-WIP1', start_date, fy, ynm, 1, 'asset-wip-opening', 'system', 'posted', 'Work-in-progress opening balance', 340000, 340000, 'System'
        FROM property.financial_year WHERE id=fy RETURNING id INTO jid;
    INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration) VALUES
      (jid, wip, 340000, 0, 'Library extension WIP'), (jid, surplus, 0, 340000, 'WIP opening equity');
  END IF;

  -- enrich the Asset Management Plans with the full IP&R narrative
  UPDATE property.asset_management_plan SET
    lifecycle_strategy = 'Maintain buildings through planned servicing; renew major components (roof, HVAC) at end of life; dispose of surplus buildings.',
    demand_forecast    = 'Stable demand; modest growth in community-facility use over the 10-year horizon.',
    risk_summary       = 'Key risk: HVAC and roof failure in the administration building. Critical assets inspected annually.',
    financial_summary  = '10-year renewal demand ~$1.2M against forecast funding of ~$0.9M — a modest gap addressed through the improvement plan.',
    improvement_plan   = 'Complete condition assessments on all buildings; move to a componentised renewal model; improve cost estimates.',
    key_assumptions    = 'Useful lives per the AASB 116 componentisation; replacement costs indexed at 3% p.a.',
    data_confidence    = 'B'
    WHERE name='Buildings Asset Management Plan';
  UPDATE property.asset_management_plan SET
    lifecycle_strategy = 'Preventive reseal program to extend pavement life; renew at condition 4; bridge rehabilitation over replacement where viable.',
    demand_forecast    = 'Traffic growth on key routes; heavy-vehicle demand increasing on the freight network.',
    risk_summary       = 'Critical bridge assets carry the highest consequence of failure; Kellerton Bridge scheduled for deck rehabilitation.',
    financial_summary  = 'Renewal demand exceeds available funding; grant funding (Fixing Local Roads) closes part of the gap.',
    improvement_plan   = 'Adopt a pavement-management system; complete a full network condition survey.',
    key_assumptions    = 'Sealed roads 60-year life, bridges 80-100 years; deterioration linear to condition 4.',
    data_confidence    = 'B'
    WHERE name='Roads & Transport Asset Management Plan';
  UPDATE property.asset_management_plan SET
    lifecycle_strategy = 'Preserve and enhance recreational land; land is not depreciated.',
    demand_forecast    = 'Population growth increases demand for open space and recreation facilities.',
    risk_summary       = 'Low financial risk (land non-depreciable); amenity and encroachment risks managed operationally.',
    data_confidence    = 'C'
    WHERE name='Open Space & Land Asset Management Plan';
END $$;
-- @demo-end
