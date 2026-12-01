-- =============================================================================
-- 0025_finance_ar.sql  —  Accounts Receivable demo data.
-- Debtor categories mapped to revenue accounts, plus a few demo debtors.
-- =============================================================================

INSERT INTO property.ar_debtor_category (code, name, revenue_account_id, sort_order)
SELECT v.code, v.name, a.id, v.so FROM (VALUES
    ('SUNDRY',     'Sundry Debtors',        '4400', 10),
    ('COMMERCIAL', 'Commercial Charges',    '4400', 20),
    ('HIRE',       'Facility & Plant Hire', '4400', 30),
    ('GOVERNMENT', 'Government & Grants',    '4500', 40)
  ) AS v(code, name, rev, so)
  LEFT JOIN property.gl_account a ON a.code = v.rev
ON CONFLICT (code) DO NOTHING;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- a few demo debtors (linked to existing customers where possible)
INSERT INTO property.ar_debtor (debtor_number, name, email, category_id, terms_days, postal_line1, postal_suburb, postal_state, postal_postcode)
SELECT 'DR' || lpad((100000 + g)::text, 6, '0'),
       v.name, v.email,
       (SELECT id FROM property.ar_debtor_category WHERE code = v.cat),
       v.terms, v.addr, v.suburb, 'NSW', v.pc
  FROM (VALUES
    (1, 'Beardy Holdings Pty Ltd',      'accounts@beardy.example', 'COMMERCIAL', 30, '12 Market St', 'Armidale', '2350'),
    (2, 'Kellerton Cricket Club',       'treasurer@kcc.example',   'HIRE',       14, '3 Oval Rd',    'Kellerton', '2888'),
    (3, 'NSW Department of Planning',    'ap@planning.nsw.example', 'GOVERNMENT', 30, 'GPO Box 39',   'Sydney',   '2001'),
    (4, 'Barunga Earthworks Pty Ltd',   'admin@barungaew.example', 'COMMERCIAL', 30, '48 Depot Rd',  'Barunga',  '2887')
  ) AS v(g, name, email, cat, terms, addr, suburb, pc)
ON CONFLICT (debtor_number) DO NOTHING;

-- @demo-end

-- map debtor categories to a reporting function (for income-by-function)
UPDATE property.ar_debtor_category dc SET cost_centre_id = f.id
  FROM property.gl_cost_centre f
 WHERE COALESCE(to_jsonb(f)->>'legacy_code', f.code) = CASE dc.code
    WHEN 'SUNDRY'     THEN 'ADMIN'
    WHEN 'COMMERCIAL' THEN 'ECON'
    WHEN 'HIRE'       THEN 'RECR'
    WHEN 'GOVERNMENT' THEN 'ADMIN'
 END
   AND dc.cost_centre_id IS NULL;
