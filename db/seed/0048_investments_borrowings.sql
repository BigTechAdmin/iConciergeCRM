-- =============================================================================
-- 0048_investments_borrowings.sql
--
-- GL accounts for borrowings + a representative Cash & Investment register and a
-- sample TCorp loan (with a generated amortising repayment schedule) so both
-- registers are demonstrable. Idempotent.
-- =============================================================================

-- Borrowings liability + borrowing-costs expense accounts.
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES
  ('2600', 'Borrowings',      'liability', 'credit', false, 88, '2000'),
  ('5700', 'Borrowing Costs', 'expense',   'debit',  false, 79, '5000'),
  ('1700', 'Right-of-Use Assets', 'asset',  'debit',  false, 45, '1000'),
  ('2650', 'Lease Liabilities', 'liability', 'credit', false, 89, '2000'),
  ('5750', 'Lease Interest',    'expense',   'debit',  false, 80, '5000')
ON CONFLICT (code) DO NOTHING;

-- --- Cash & Investment register ---------------------------------------------
-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
INSERT INTO property.investment (reference, institution, instrument_type, sp_rating, fund, principal, interest_rate, purchase_date, maturity_date, is_mio_compliant, status)
SELECT v.reference, v.institution, v.itype, v.rating, v.fund, v.principal, v.rate, v.pd::date, v.md::date, v.mio, 'active'
FROM (VALUES
  ('INV00001', 'Commonwealth Bank of Australia', 'term_deposit', 'A-1+', 'general', 2000000, 4.85, '2026-04-01', '2026-10-01', true),
  ('INV00002', 'National Australia Bank',         'term_deposit', 'A-1+', 'general', 1500000, 4.92, '2026-05-15', '2027-05-15', true),
  ('INV00003', 'Bendigo & Adelaide Bank',         'term_deposit', 'A-2',  'general', 1000000, 5.05, '2026-06-01', '2026-12-01', true),
  ('INV00004', 'NSW TCorp Long-Term Growth Fund', 'tcorp',        'AA',   'general', 3000000, 5.40, '2026-01-10', NULL,         true),
  ('INV00005', 'Westpac (water fund)',            'at_call',      'A-1+', 'water',   750000,  4.35, '2026-06-20', NULL,         true)
) AS v(reference, institution, itype, rating, fund, principal, rate, pd, md, mio)
WHERE NOT EXISTS (SELECT 1 FROM property.investment i WHERE i.reference = v.reference);

-- Advance the investment sequence past the seeded references so new investments
-- don't collide with INV00001..INV00005.
UPDATE meta.sequence_generator SET next_value = GREATEST(next_value, 6) WHERE code = 'INVESTMENT_NUMBER';

-- --- …and the OPENING BALANCE agrees with the register ----------------------
-- The opening journal in seed 0024 put a round $5,000,000 into 1150 "Cash -
-- Investments"; the register above holds $8,250,000. A demonstration dataset
-- whose investment register disagrees with its own balance sheet by $3.25m is
-- the first thing a finance director checks in an evaluation, and while it sat
-- there it also MASKED a real defect: placing a deposit did not post to the
-- ledger at all, so nobody could tell the gap apart from the one the seed had
-- built in (see migration 0286).
--
-- 0024 cannot read the register because it runs first, so the correction is
-- made here, where the register exists: set the investment line to what the
-- council actually holds and carry the difference to accumulated surplus, which
-- is where an opening balance goes.
DO $$
DECLARE
  jid uuid; inv uuid; surplus uuid; held numeric; was numeric; diff numeric;
BEGIN
  SELECT id INTO jid FROM property.gl_journal WHERE journal_number = 'OPEN-0001';
  IF jid IS NULL THEN RETURN; END IF;
  SELECT id INTO inv     FROM property.gl_account WHERE code = '1150';
  SELECT id INTO surplus FROM property.gl_account WHERE code = '3100';
  SELECT COALESCE(SUM(principal), 0) INTO held FROM property.investment WHERE status = 'active';
  SELECT COALESCE(debit, 0) INTO was FROM property.gl_entry WHERE journal_id = jid AND account_id = inv;
  diff := held - was;
  IF diff = 0 THEN RETURN; END IF;
  UPDATE property.gl_entry SET debit = held WHERE journal_id = jid AND account_id = inv;
  UPDATE property.gl_entry SET credit = credit + diff WHERE journal_id = jid AND account_id = surplus;
  UPDATE property.gl_journal
     SET total_debit = total_debit + diff, total_credit = total_credit + diff
   WHERE id = jid;
END $$;

-- --- Sample loan + generated amortising schedule ----------------------------
DO $$
DECLARE
  b_id uuid;
  p numeric := 5000000;         -- $5,000,000 borrowed
  annual numeric := 4.75;       -- 4.75% pa
  months int := 120;            -- 10-year loan
  per_year int := 4;            -- quarterly
  n int := 120 / 3;             -- 40 quarterly repayments
  i numeric := (4.75/100)/4;    -- periodic rate
  pmt numeric;
  bal numeric := 5000000;
  k int;
  due date;
  intr numeric;
  prin numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM property.borrowing WHERE reference = 'LOAN0001') THEN
    pmt := round(p * i / (1 - power(1 + i, -n)), 2);
    INSERT INTO property.borrowing (reference, lender, purpose, fund, principal, interest_rate, drawdown_date, term_months, repayment_frequency, status, liability_account_code, interest_account_code)
    VALUES ('LOAN0001', 'NSW Treasury Corporation (TCorp)', 'Aquatic centre redevelopment', 'general', p, annual, '2025-07-01', months, 'quarterly', 'active', '2600', '5700')
    RETURNING id INTO b_id;
    FOR k IN 1..n LOOP
      due := (date '2025-07-01' + ((k) * 3 || ' months')::interval)::date;
      intr := round(bal * i, 2);
      IF k = n THEN prin := bal; ELSE prin := round(pmt - intr, 2); END IF;
      INSERT INTO property.borrowing_repayment (borrowing_id, seq, due_date, opening_balance, principal, interest, total, closing_balance)
      VALUES (b_id, k, due, bal, prin, intr, round(prin + intr, 2), round(bal - prin, 2));
      bal := round(bal - prin, 2);
    END LOOP;
  END IF;
END $$;

-- @demo-end
