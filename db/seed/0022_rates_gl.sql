-- =============================================================================
-- 0022_rates_gl.sql — seed a standard rates chart of accounts + posting rules.
-- Idempotent.
-- =============================================================================

INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order) VALUES
  ('1200', 'Rates & Charges Debtors',   'asset',   'debit',  true,  10),
  ('1100', 'Cash at Bank',              'asset',   'debit',  false, 20),
  ('4100', 'Rates & Annual Charges Income', 'income', 'credit', false, 30),
  ('4200', 'Interest on Overdue Rates', 'income',  'credit', false, 40),
  ('4300', 'Legal / Recovery Income',   'income',  'credit', false, 50),
  ('5100', 'Pensioner / Special Rebates', 'expense','debit', false, 60),
  ('5200', 'Rates Written Off',         'expense', 'debit',  false, 70),
  ('2150', 'Rates Received in Advance', 'liability', 'credit', false, 80)
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.gl_posting_rule (event_code, description, debit_account_id, credit_account_id)
SELECT v.event, v.descr, dr.id, cr.id
  FROM (VALUES
    ('levy',     'Rates & charges levied',        '1200', '4100'),
    ('rebate',   'Pensioner / special rebate',    '5100', '1200'),
    ('payment',  'Rates payment received',        '1100', '1200'),
    ('writeoff', 'Rates written off',             '5200', '1200'),
    ('interest', 'Interest on overdue rates',     '1200', '4200'),
    ('legal',    'Legal / recovery fee charged',  '1200', '4300'),
    ('refund',   'Refund of overpaid rates',      '1200', '1100'),
    ('prepaid',  'Credit balances held as rates received in advance', '1200', '2150')
  ) AS v(event, descr, dr_code, cr_code)
  JOIN property.gl_account dr ON dr.code = v.dr_code
  JOIN property.gl_account cr ON cr.code = v.cr_code
ON CONFLICT (event_code) DO NOTHING;
