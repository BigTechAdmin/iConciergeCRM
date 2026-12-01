-- =============================================================================
-- 0033_cost_allocation.sql  —  demo cost-allocation setup.
--
-- Two overhead pools (Corporate Overhead, IT Services) with a balance to
-- distribute, four operating destination accounts, two cost drivers, and two
-- allocation groups (one by percentage, one by a driver) so the module is
-- demonstrable out of the box. Idempotent.
-- =============================================================================

-- --- Overhead pool + destination expense accounts ----------------------------
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES
  ('5810', 'Roads & Bridges',        'expense', 'debit', false, 581, '5000'),
  ('5820', 'Parks & Recreation',     'expense', 'debit', false, 582, '5000'),
  ('5830', 'Waste Management',        'expense', 'debit', false, 583, '5000'),
  ('5840', 'Library & Community',     'expense', 'debit', false, 584, '5000'),
  ('5910', 'Corporate Overhead Pool','expense', 'debit', false, 591, '5000'),
  ('5920', 'IT Services Pool',       'expense', 'debit', false, 592, '5000')
ON CONFLICT (code) DO NOTHING;

-- --- Cost drivers ------------------------------------------------------------
INSERT INTO property.cost_driver (code, name, unit_label, description) VALUES
  ('HEADCOUNT', 'Headcount',     'staff', 'Full-time-equivalent staff in each function'),
  ('PCS',       'Number of PCs', 'PCs',   'Desktop/laptop devices supported in each function')
ON CONFLICT (code) DO NOTHING;

-- --- Allocation groups -------------------------------------------------------
-- Corporate Overhead — split by fixed percentages.
INSERT INTO property.allocation_group (code, name, description, basis, allocation_percent, sequence)
VALUES ('CORP_OH', 'Corporate Overhead', 'Governance, finance & HR distributed to services', 'percentage', 100, 10)
ON CONFLICT (code) DO NOTHING;
-- IT Services — split by the number of PCs each function uses.
INSERT INTO property.allocation_group (code, name, description, basis, cost_driver_id, allocation_percent, sequence)
SELECT 'IT_OH', 'IT Services', 'IT & digital support recovered by device count', 'driver', d.id, 100, 20
  FROM property.cost_driver d WHERE d.code='PCS'
ON CONFLICT (code) DO NOTHING;

-- sources
INSERT INTO property.allocation_group_source (group_id, account_id)
SELECT g.id, a.id FROM property.allocation_group g JOIN property.gl_account a ON a.code='5910' WHERE g.code='CORP_OH'
ON CONFLICT DO NOTHING;
INSERT INTO property.allocation_group_source (group_id, account_id)
SELECT g.id, a.id FROM property.allocation_group g JOIN property.gl_account a ON a.code='5920' WHERE g.code='IT_OH'
ON CONFLICT DO NOTHING;

-- percentage targets for Corporate Overhead
INSERT INTO property.allocation_group_target (group_id, account_id, percent)
SELECT g.id, a.id, v.pct FROM property.allocation_group g
  JOIN (VALUES ('5810',40),('5820',25),('5830',20),('5840',15)) AS v(code,pct) ON true
  JOIN property.gl_account a ON a.code=v.code
 WHERE g.code='CORP_OH'
ON CONFLICT (group_id, account_id) DO NOTHING;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- driver quantities for IT Services (number of PCs per function), current year
INSERT INTO property.cost_driver_value (cost_driver_id, account_id, financial_year_id, quantity)
SELECT d.id, a.id, fy.id, v.qty
  FROM property.cost_driver d
  JOIN (VALUES ('5810',30),('5820',20),('5830',15),('5840',35)) AS v(code,qty) ON true
  JOIN property.gl_account a ON a.code=v.code
  JOIN property.financial_year fy ON fy.is_current
 WHERE d.code='PCS'
ON CONFLICT (cost_driver_id, account_id, financial_year_id) DO NOTHING;

-- --- Put a balance into the pools so there is something to allocate ----------
DO $$
DECLARE j uuid; fy uuid; ynm text; per int;
BEGIN
  IF EXISTS (SELECT 1 FROM property.gl_journal WHERE source='cost-pool-demo') THEN RETURN; END IF;
  SELECT id, code INTO fy, ynm FROM property.financial_year WHERE is_current LIMIT 1;
  SELECT period_no INTO per FROM property.gl_period WHERE financial_year_id=fy ORDER BY period_no LIMIT 1;
  -- Reclassify overhead into the two pools (a move WITHIN expenses so it leaves
  -- total operating expenditure and the bank untouched — just gives the demo
  -- pools a balance to allocate).
  INSERT INTO property.gl_journal (journal_number, journal_date, financial_year_id, period_code, period_no, source, journal_type, status, narration, total_debit, total_credit, posted_by)
  VALUES (meta.next_sequence_value('GL_MANUAL_JOURNAL'), current_date, fy, ynm, per, 'cost-pool-demo', 'system', 'posted', 'Overhead pooled for allocation (demo)', 140000, 140000, 'System')
  RETURNING id INTO j;
  INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration)
  SELECT j, a.id, x.dr, x.cr, 'Overhead pooled' FROM (VALUES
    ('5910', 100000, 0), ('5920', 40000, 0), ('5600', 0, 140000)
  ) AS x(code,dr,cr) JOIN property.gl_account a ON a.code=x.code;
END $$;

-- @demo-end
