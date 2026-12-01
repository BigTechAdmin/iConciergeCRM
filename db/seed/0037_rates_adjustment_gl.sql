-- =============================================================================
-- 0037_rates_adjustment_gl.sql  —  GL posting rule for rates adjustments.
--
-- Adjustments (receipt reversals, manual balance corrections) move the rates
-- debtors control, so they must post to the GL or the debtors control account
-- can never reconcile to the sum of assessment balances. Adds a "Rates
-- Adjustments" account and a posting rule (Dr debtors / Cr adjustments for a
-- positive adjustment; the service swaps the sides for a negative one).
-- Idempotent.
-- =============================================================================

INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order) VALUES
  ('5300', 'Rates Adjustments', 'expense', 'debit', false, 55)
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.gl_posting_rule (event_code, description, debit_account_id, credit_account_id)
SELECT v.event, v.descr, dr.id, cr.id
  FROM (VALUES ('adjustment', 'Rates balance adjustment', '1200', '5300')) AS v(event, descr, dr_code, cr_code)
  JOIN property.gl_account dr ON dr.code = v.dr_code
  JOIN property.gl_account cr ON cr.code = v.cr_code
ON CONFLICT (event_code) DO NOTHING;
