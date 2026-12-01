-- =============================================================================
-- 0026_finance_ap.sql  —  Accounts Payable demo data.
-- Creditor categories mapped to expense accounts, plus a few demo creditors.
-- =============================================================================

INSERT INTO property.ap_creditor_category (code, name, expense_account_id, sort_order)
SELECT v.code, v.name, a.id, v.so FROM (VALUES
    ('CONTRACTOR', 'Contractors & Materials', '5400', 10),
    ('UTILITIES',  'Utilities & Services',    '5400', 20),
    ('PROFSERV',   'Professional Services',   '5400', 30),
    ('PLANT',      'Plant, Fuel & Equipment', '5400', 40),
    ('OTHER',      'Other Operating',         '5600', 50)
  ) AS v(code, name, exp, so)
  LEFT JOIN property.gl_account a ON a.code = v.exp
ON CONFLICT (code) DO NOTHING;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- a few demo creditors (suppliers the council pays)
INSERT INTO property.ap_creditor (creditor_number, name, email, abn, category_id, terms_days, payment_method, bank_bsb, bank_account, bank_account_name, postal_line1, postal_suburb, postal_state, postal_postcode)
SELECT 'CR' || lpad((100000 + g)::text, 6, '0'),
       v.name, v.email, v.abn,
       (SELECT id FROM property.ap_creditor_category WHERE code = v.cat),
       v.terms, v.method, v.bsb, v.acct, v.name, v.addr, v.suburb, 'NSW', v.pc
  FROM (VALUES
    (1, 'Northern Tablelands Plant Hire', 'accounts@ntph.example',   '54 002 118 001', 'PLANT',      30, 'eft', '082-355', '11223344', '5 Industrial Dr', 'Armidale',  '2350'),
    (2, 'Essential Energy',               'billing@essential.example','61 500 700 002','UTILITIES',   14, 'eft', '032-000', '55667788', 'Locked Bag 5',    'Port Macquarie', '2444'),
    (3, 'Barunga Civil Contractors',      'admin@barungacivil.example','88 121 998 003','CONTRACTOR', 30, 'eft', '112-879', '99887766', '48 Depot Rd',     'Barunga',   '2887'),
    (4, 'McPherson Legal',                'accounts@mcphersonlegal.example','12 345 678 004','PROFSERV',30,'cheque', NULL,    NULL,      '9 Court Lane',    'Tamworth',  '2340')
  ) AS v(g, name, email, abn, cat, terms, method, bsb, acct, addr, suburb, pc)
ON CONFLICT (creditor_number) DO NOTHING;

-- @demo-end

-- map creditor categories to a reporting function (for expense-by-function)
UPDATE property.ap_creditor_category cc SET cost_centre_id = f.id
  FROM property.gl_cost_centre f
 WHERE COALESCE(to_jsonb(f)->>'legacy_code', f.code) = CASE cc.code
    WHEN 'CONTRACTOR' THEN 'TRANS'
    WHEN 'UTILITIES'  THEN 'HOUS'
    WHEN 'PROFSERV'   THEN 'ADMIN'
    WHEN 'PLANT'      THEN 'TRANS'
    WHEN 'OTHER'      THEN 'ADMIN'
 END
   AND cc.cost_centre_id IS NULL;
