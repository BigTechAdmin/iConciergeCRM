-- =============================================================================
-- 0139_water_posting_rules.sql
--
-- WHERE WATER MONEY GOES IN THE LEDGER.
--
-- Two posting rules, on the same mechanism the rates module uses (see
-- db/seed/0022_rates_gl.sql), so a council changes the accounts in the one
-- screen it already knows rather than in a water screen of its own:
--
--   water_billing   a billing run raises charges:  debtors Dr / water income Cr
--   water_payment   money is taken on an account:  bank Dr / debtors Cr
--
-- ===================== WHY THIS IS A SEED AND NOT A MIGRATION ================
--
-- Because a posting rule has to NAME two accounts, and the chart of accounts
-- does not exist when migrations run. Migration 0300 created these two rows and
-- selected the account ids inside it, which is how they came to be created with
-- both account columns NULL: 0022 and 0024, which insert the accounts, are
-- seeds and run afterwards. The product then looked configured and refused the
-- first billing run of a council's life with "the water_billing posting rule has
-- no accounts against it". A rule with no accounts is worse than no rule.
--
-- So the rules are created here, after the chart exists, and the statements are
-- written to REPAIR as well as to create: an install that already carries the
-- empty rows from an earlier run of 0300 gets its accounts filled in rather
-- than a duplicate-key error.
--
-- ================== THE SCHEME'S OWN REVENUE ACCOUNT STILL WINS ==============
--
-- `water_tariff.revenue_account_id` overrides the credit account above, per
-- scheme per year, and WaterService.postRunToGl prefers it. That is the usual
-- arrangement in a council that runs more than one scheme: the town supply and a
-- village scheme report separately. This rule is the fallback, and the fallback
-- is what makes a council that has not set one able to bill at all.
-- =============================================================================

-- The two accounts these rules need, in case a council's chart does not carry
-- them. 1200 and 4100 are what 0022 seeds for rates and what a NSW council's
-- water business posts to as well: the water fund is a FUND on the journal, not
-- a separate chart.
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order) VALUES
  ('1200', 'Rates & Charges Debtors',       'asset',  'debit',  true, 10),
  ('4100', 'Rates & Annual Charges Income', 'income', 'credit', false, 30)
ON CONFLICT (code) DO NOTHING;

-- water_billing: the charge is raised.
INSERT INTO property.gl_posting_rule (event_code, description, debit_account_id, credit_account_id)
SELECT 'water_billing', 'Water consumption and access charges billed',
       (SELECT id FROM property.gl_account WHERE code = '1200'),
       (SELECT id FROM property.gl_account WHERE code = '4100')
 WHERE NOT EXISTS (SELECT 1 FROM property.gl_posting_rule WHERE event_code = 'water_billing');

-- water_payment: the money arrives.
INSERT INTO property.gl_posting_rule (event_code, description, debit_account_id, credit_account_id)
SELECT 'water_payment', 'Water account payment received',
       (SELECT id FROM property.gl_account WHERE code = '1100'),
       (SELECT id FROM property.gl_account WHERE code = '1200')
 WHERE NOT EXISTS (SELECT 1 FROM property.gl_posting_rule WHERE event_code = 'water_payment');

/* And the repair, for an install that already holds the empty rows. Only the
   NULL columns are filled: a council that has pointed water income at an
   account of its own keeps it. */
UPDATE property.gl_posting_rule r
   SET debit_account_id = COALESCE(r.debit_account_id, (SELECT id FROM property.gl_account WHERE code = '1200')),
       credit_account_id = COALESCE(r.credit_account_id, (SELECT id FROM property.gl_account WHERE code = '4100'))
 WHERE r.event_code = 'water_billing'
   AND (r.debit_account_id IS NULL OR r.credit_account_id IS NULL);

UPDATE property.gl_posting_rule r
   SET debit_account_id = COALESCE(r.debit_account_id, (SELECT id FROM property.gl_account WHERE code = '1100')),
       credit_account_id = COALESCE(r.credit_account_id, (SELECT id FROM property.gl_account WHERE code = '1200'))
 WHERE r.event_code = 'water_payment'
   AND (r.debit_account_id IS NULL OR r.credit_account_id IS NULL);
