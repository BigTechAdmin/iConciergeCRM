-- =============================================================================
-- 0027_assets.sql  —  Asset classes (NSW / Special Schedule 7 groupings) + demo.
-- Each class maps to the PP&E cost account (1400), accumulated depreciation
-- (1490), the depreciation expense (5500) and a reporting function.
-- =============================================================================

INSERT INTO property.asset_class (code, name, asset_account_id, accum_dep_account_id, dep_expense_account_id, cost_centre_id, default_useful_life, is_depreciable, sort_order)
SELECT v.code, v.name, ac.id, ad.id, de.id, cc.id, v.life, v.depr, v.so
  FROM (VALUES
    ('LAND',      'Land',                       NULL,   NULL, false, 10),
    ('BUILD',     'Buildings',                  'RECR', 50,   true,  20),
    ('ROADS',     'Roads & Bridges',            'TRANS',60,   true,  30),
    ('FOOTPATH',  'Footpaths & Kerbing',        'TRANS',40,   true,  40),
    ('STORM',     'Stormwater Drainage',        'ENV',  80,   true,  50),
    ('WATER',     'Water Supply Network',       'WATER',70,   true,  60),
    ('SEWER',     'Sewerage Network',           'SEWER',70,   true,  70),
    ('PLANT',     'Plant & Equipment',          'TRANS',10,   true,  80),
    ('OFFICE',    'Office Equipment & IT',      'ADMIN',5,    true,  90),
    ('FURN',      'Furniture & Fittings',       'ADMIN',10,   true, 100)
  ) AS v(code, name, fn, life, depr, so)
  LEFT JOIN property.gl_account ac ON ac.code = '1400'
  LEFT JOIN property.gl_account ad ON ad.code = '1490'
  LEFT JOIN property.gl_account de ON de.code = '5500'
  LEFT JOIN property.gl_cost_centre cc ON COALESCE(to_jsonb(cc)->>'legacy_code', cc.code) = v.fn
ON CONFLICT (code) DO NOTHING;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- A few demo assets so the register, depreciation and reports have something to show.
INSERT INTO property.asset (asset_number, name, description, class_id, cost_centre_id, location, status,
       acquisition_date, acquisition_cost, residual_value, useful_life_years, accumulated_depreciation,
       fair_value, condition, replacement_cost, responsible_officer)
SELECT 'AST' || lpad((100000 + v.g)::text, 6, '0'), v.name, v.descr,
       (SELECT id FROM property.asset_class WHERE code = v.cls),
       (SELECT cost_centre_id FROM property.asset_class WHERE code = v.cls),
       v.loc, 'active', v.acq::date, v.cost, v.resid, v.life, v.accum, v.fv, v.cond, v.repl, v.officer
  FROM (VALUES
    (1, 'Council Administration Building', 'Main civic offices', 'BUILD', 'Beardy St, Armidale', '2010-07-01', 4200000, 0, 40, 1050000, 5200000, 2, 5600000, 'Manager Buildings'),
    (2, 'Main Street Reconstruction',      'Beardy St pavement', 'ROADS', 'Beardy St, Armidale', '2016-06-30', 1800000, 0, 60,  270000, 2100000, 2, 2400000, 'Manager Works'),
    (3, 'Kellerton Bridge',                'Concrete road bridge','ROADS','Kellerton Rd',        '2005-01-15', 2600000, 0, 80,  585000, 3000000, 3, 3400000, 'Manager Works'),
    (4, 'Grader — Caterinno 12M',          'Motor grader',        'PLANT','Depot',               '2021-09-01',  480000, 40000,10,  132000,  480000, 2,  520000, 'Fleet Officer'),
    (5, 'Civic Park Land',                 'Recreation reserve',  'LAND', 'Central Armidale',    '1995-06-30', 1200000, 0, NULL,      0, 1600000, 1, NULL, 'Manager Open Space')
  ) AS v(g, name, descr, cls, loc, acq, cost, resid, life, accum, fv, cond, repl, officer)
ON CONFLICT (asset_number) DO NOTHING;

-- Opening-balance journal for the seeded assets, so the register reconciles to
-- the ledger from day one:  Dr PP&E (cost)  Cr Accumulated Depreciation  Cr Surplus.
DO $$
DECLARE
  fy uuid; ynm text; jid uuid;
  ppe uuid; accum uuid; surplus uuid;
  t_cost numeric; t_accum numeric;
BEGIN
  SELECT id, code INTO fy, ynm FROM property.financial_year WHERE is_current LIMIT 1;
  IF fy IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM property.gl_journal WHERE source='asset-opening') THEN RETURN; END IF;
  SELECT COALESCE(sum(acquisition_cost),0), COALESCE(sum(accumulated_depreciation),0)
    INTO t_cost, t_accum FROM property.asset WHERE status <> 'disposed';
  IF t_cost = 0 THEN RETURN; END IF;
  SELECT id INTO ppe     FROM property.gl_account WHERE code='1400';
  SELECT id INTO accum   FROM property.gl_account WHERE code='1490';
  SELECT id INTO surplus FROM property.gl_account WHERE code='3100';
  INSERT INTO property.gl_journal (journal_number, journal_date, financial_year_id, period_code, period_no, source, journal_type, status, narration, total_debit, total_credit, posted_by)
    SELECT 'OPEN-AST1', start_date, fy, ynm, 1, 'asset-opening', 'system', 'posted', 'Asset register opening balances', t_cost, t_cost, 'System'
      FROM property.financial_year WHERE id = fy
    RETURNING id INTO jid;
  INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration) VALUES
    (jid, ppe,     t_cost, 0, 'Opening PP&E at cost'),
    (jid, accum,   0, t_accum, 'Opening accumulated depreciation'),
    (jid, surplus, 0, t_cost - t_accum, 'Opening asset equity');
END $$;

-- @demo-end
