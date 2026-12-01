-- =============================================================================
-- 0024_finance_gl.sql  —  Finance GL demo data.
-- Extends the chart of accounts into a realistic local-government chart, creates
-- fiscal periods for every financial year, seeds annual budgets and posts an
-- opening-balance journal so the trial balance and statements have something to
-- show on a fresh install.
-- =============================================================================

-- ---- extend the chart of accounts ------------------------------------------
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES
  -- assets
  ('1000', 'ASSETS',                       'asset',     'debit',  false,  1,  NULL),
  ('1150', 'Cash — Investments',           'asset',     'debit',  false, 22,  '1000'),
  ('1210', 'Sundry Debtors Control',       'asset',     'debit',  true,  24,  '1000'),
  ('1300', 'GST Paid (input credits)',     'asset',     'debit',  false, 26,  '1000'),
  ('1400', 'Property, Plant & Equipment',  'asset',     'debit',  false, 28,  '1000'),
  -- liabilities
  ('2000', 'LIABILITIES',                  'liability', 'credit', false,  2,  NULL),
  ('2100', 'Creditors Control',            'liability', 'credit', true,  80,  '2000'),
  ('2160', 'Purchasing Card Liability',    'liability', 'credit', false, 81,  '2000'),
  ('2200', 'GST Collected',                'liability', 'credit', false, 82,  '2000'),
  ('2300', 'Income Received in Advance',   'liability', 'credit', false, 84,  '2000'),
  ('2400', 'Provisions & Accruals',        'liability', 'credit', false, 86,  '2000'),
  -- equity
  ('3000', 'EQUITY',                       'equity',    'credit', false,  3,  NULL),
  ('3100', 'Accumulated Surplus',          'equity',    'credit', false, 90,  '3000'),
  -- income
  ('4000', 'INCOME',                       'income',    'credit', false,  4,  NULL),
  ('4400', 'User Charges & Fees',          'income',    'credit', false, 52,  '4000'),
  ('4500', 'Grants & Contributions',       'income',    'credit', false, 54,  '4000'),
  ('4550', 'Contributed Assets',           'income',    'credit', false, 55,  '4000'),
  ('4600', 'Interest & Investment Income', 'income',    'credit', false, 56,  '4000'),
  -- expenses
  ('5000', 'EXPENSES',                     'expense',   'debit',  false,  5,  NULL),
  ('5300', 'Employee Costs',               'expense',   'debit',  false, 72,  '5000'),
  ('5400', 'Materials & Contracts',        'expense',   'debit',  false, 74,  '5000'),
  ('5500', 'Depreciation',                 'expense',   'debit',  false, 76,  '5000'),
  ('5600', 'Other Operating Expenses',     'expense',   'debit',  false, 78,  '5000')
ON CONFLICT (code) DO NOTHING;

-- group the pre-existing rates accounts under the new headings
UPDATE property.gl_account SET parent_code='1000' WHERE code IN ('1100','1200') AND parent_code IS NULL;
UPDATE property.gl_account SET parent_code='4000' WHERE code IN ('4100','4200','4300') AND parent_code IS NULL;
UPDATE property.gl_account SET parent_code='5000' WHERE code IN ('5100','5200') AND parent_code IS NULL;

-- ---- fiscal periods: 12 monthly periods per financial year -----------------
INSERT INTO property.gl_period (financial_year_id, period_no, name, start_date, end_date, status)
SELECT fy.id, g + 1,
       to_char((fy.start_date + (g || ' months')::interval), 'Mon YYYY'),
       (fy.start_date + (g || ' months')::interval)::date,
       ((fy.start_date + ((g + 1) || ' months')::interval) - interval '1 day')::date,
       CASE WHEN fy.is_current THEN 'open' ELSE 'closed' END
  FROM property.financial_year fy
  CROSS JOIN generate_series(0, 11) g
ON CONFLICT (financial_year_id, period_no) DO NOTHING;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- ---- annual budgets for the current year (so budget-vs-actual shows) --------
INSERT INTO property.gl_budget (account_id, financial_year_id, period_no, amount)
SELECT a.id, fy.id, NULL, v.amt
  FROM property.financial_year fy
  CROSS JOIN (VALUES
     ('4100', 12000000), ('4400', 1800000), ('4500', 3200000), ('4600', 450000),
     ('5300', 7400000),  ('5400', 4100000), ('5500', 2600000), ('5600', 1500000)
  ) AS v(code, amt)
  JOIN property.gl_account a ON a.code = v.code
 WHERE fy.is_current
ON CONFLICT (account_id, financial_year_id, period_no) DO NOTHING;

-- ---- opening-balance journal (balanced) so statements render ---------------
DO $$
DECLARE
  fy   uuid;
  ynm  text;
  jid  uuid;
  bank uuid; inv uuid; ppe uuid; surplus uuid;
BEGIN
  SELECT id, code INTO fy, ynm FROM property.financial_year WHERE is_current LIMIT 1;
  IF fy IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM property.gl_journal WHERE source='opening') THEN RETURN; END IF;
  SELECT id INTO bank    FROM property.gl_account WHERE code='1100';
  SELECT id INTO inv     FROM property.gl_account WHERE code='1150';
  SELECT id INTO ppe     FROM property.gl_account WHERE code='1400';
  SELECT id INTO surplus FROM property.gl_account WHERE code='3100';
  -- Property, plant & equipment is established by the asset register's opening
  -- balances (seed 0027) so the register always reconciles to the ledger; the
  -- opening journal here covers only the liquid assets.
  INSERT INTO property.gl_journal (journal_number, journal_date, financial_year_id, period_code, period_no, source, journal_type, status, narration, total_debit, total_credit, posted_by)
    SELECT 'OPEN-0001', start_date, fy, ynm, 1, 'opening', 'system', 'posted', 'Opening balances', 7500000, 7500000, 'System'
      FROM property.financial_year WHERE id = fy
    RETURNING id INTO jid;
  INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration) VALUES
    (jid, bank,     2500000, 0, 'Opening cash at bank'),
    (jid, inv,      5000000, 0, 'Opening investments'),
    (jid, surplus,  0, 7500000, 'Opening accumulated surplus');
END $$;

-- @demo-end
