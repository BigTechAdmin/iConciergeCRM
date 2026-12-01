-- =============================================================================
-- 0169_ar_collections_reference.sql — the ladder a council starts from, the fee
-- it may charge at a step, and the five debtors this module exists for.
--
-- ======================= WHY THE LADDER SHIPS AT ALL ========================
--
-- Module 5 shipped its pool classes UNCONFIRMED, because which classes the Act
-- requires is a reading of legislation and this product is not entitled to make
-- one. Collections is different and the difference is worth saying out loud:
-- THERE IS NO STATUTORY LADDER. Sundry debt recovery is the council's own terms
-- of trade, adopted by resolution, and the only thing the law constrains is what
-- may be done at the very end of it. So the product is not holding back a
-- reading of anything; it simply does not know what this council resolved.
--
-- Which means the honest default is a WORKING ladder the council edits, not an
-- empty screen. Four steps at seven, twenty-one, forty-two and seventy days is
-- the shape most published council policies take, and every one of those figures
-- is on the Collections Settings screen with a sentence saying it is the
-- council's to change.
--
-- WHAT DOES NOT SHIP IS THE WORDING, and `may_send` is off until somebody
-- writes it. The words in a demand for money are the council's statement to a
-- resident or to a business, they are read out at the counter when somebody
-- comes in upset, and a form of words this product invented would be a council
-- demanding money in sentences nobody there approved. So a council gets the
-- register, the stages, the floor and the worklist on day one, and the ladder
-- sends nothing until it has been given something to say.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- THE FEE A STEP MAY CHARGE.
--
-- No amount, like every other fee this product ships. An administration charge
-- for sending a demand is lawful where the council has adopted one and is not
-- lawful where it has not, and the figure is in the council's adopted fees and
-- charges rather than here. `allow_waiver` is true because the commonest thing
-- that happens to this fee is an officer taking it off when the debtor turns out
-- to have paid on time and the receipt had not been allocated.
-- ---------------------------------------------------------------------------
INSERT INTO property.fee (fee_code, name, module_code, fee_kind, gst_treatment, is_statutory, allow_waiver, is_active, description)
SELECT v.code, v.name, 'finance', 'flat', 'gst_free', false, true, true, v.descr
  FROM (VALUES
    ('AR_NOTICE_FEE', 'Debt recovery notice administration fee',
     'Charged at a step of the council''s debt recovery ladder where the council has adopted a fee for it. Ships with '
     || 'NO AMOUNT: an administration charge is recoverable where it is in the adopted fees and charges and is not '
     || 'recoverable where it is not, so a figure invented here would be a council charging something it never '
     || 'resolved to charge. Enter your council''s adopted figure, or nil.'),
    ('AR_REFERRAL_FEE', 'Debt recovery referral cost',
     'What it costs the council to hand a debt to an agent or to its solicitors, where the council recovers that from '
     || 'the debtor. Also with no amount, and for a harder reason than the one above: this figure is what somebody '
     || 'else charges the council, it changes per matter, and the council''s own policy decides whether any of it is '
     || 'passed on at all.')
  ) AS v(code, name, descr)
 WHERE NOT EXISTS (SELECT 1 FROM property.fee f WHERE f.fee_code = v.code);

-- ---------------------------------------------------------------------------
-- THE LADDER.
--
-- `allow_days` beside `from_days` is the pair that makes a policy checkable: a
-- council reading "the first notice goes at 21 days and allows 21 days" can hold
-- it against the resolution, and a council reading only "21" cannot.
--
-- NONE OF THE FOUR CHARGES A FEE, and that is deliberate rather than a gap. A
-- council that has adopted an administration charge ticks the step and chooses
-- the fee; a council that has not would otherwise find this product had started
-- charging its debtors on its behalf.
-- ---------------------------------------------------------------------------
INSERT INTO property.ar_dunning_stage (code, name, from_days, allow_days, is_referral, seq, wording)
SELECT v.code, v.name, v.from_days, v.allow_days, v.referral, v.seq, NULL
  FROM (VALUES
    ('REMINDER',      'Reminder',                    7,  14, false, 10),
    ('FIRST_NOTICE',  'First notice',               21,  21, false, 20),
    ('FINAL_NOTICE',  'Final notice',               42,  28, false, 30),
    ('REFERRAL',      'Referred for recovery',      70, NULL, true,  40)
  ) AS v(code, name, from_days, allow_days, referral, seq)
 WHERE NOT EXISTS (SELECT 1 FROM property.ar_dunning_stage s WHERE s.code = v.code);


-- ---------------------------------------------------------------------------
-- THE DEMONSTRATION DATA.
--
-- Five debtors, and each one is a case the register used to get wrong. They are
-- here so the five can be put side by side on one screen rather than argued
-- about, and the fenced block means a council loading its own ledger gets none
-- of them.
-- ---------------------------------------------------------------------------
-- @demo-begin
DO $$
DECLARE
  cat    uuid;
  cust   uuid;
  debtor uuid;
  inv    uuid;
  arr    uuid;
  jrn    uuid;
  fy     uuid;
  ynm    text;
  demo_total numeric;
BEGIN
  SELECT id INTO cat FROM property.ar_debtor_category ORDER BY sort_order, code LIMIT 1;

  -- (a) THE ONE THIS MODULE EXISTS FOR. A debtor who owes real money, is well
  --     past the final notice on days, and IS PAYING BY ARRANGEMENT exactly as
  --     agreed. The old run sent this person a final notice every month.
  SELECT id INTO cust FROM property.customer ORDER BY created_at LIMIT 1;
  INSERT INTO property.ar_debtor
    (debtor_number, customer_id, name, email, phone, category_id, terms_days, delivery, is_active, notes)
  VALUES ('SD-900001', cust, 'Demonstration Hall Hirer', 'hirer@example.test', '0400 000 001',
          cat, 30, 'email', true,
          'Demonstration data. Rang the council, agreed an arrangement, and has kept to it.')
  RETURNING id INTO debtor;
  INSERT INTO property.ar_invoice
    (invoice_number, debtor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status)
  VALUES ('SDI-900001', debtor, current_date - 150, current_date - 120,
          'Hall hire, three nights, and cleaning', 1200, 120, 1320, 820, 'part_paid')
  RETURNING id INTO inv;
  INSERT INTO property.ar_arrangement
    (arrangement_number, debtor_id, requested_at, source, instalment_amount, frequency,
     first_due_on, next_due_on, total_at_start, paid_since_start, status,
     approved_at, approved_by_name, requested_note, note)
  VALUES (meta.next_sequence_value('AR_ARRANGEMENT_NUMBER'), debtor, now() - interval '100 days',
          'phone', 100, 'fortnightly', current_date - 98, current_date + 6, 1320, 500, 'active',
          now() - interval '99 days', 'Demonstration data',
          'I can do a hundred a fortnight on pay day, I cannot do the lot at once.',
          'Agreed over the telephone and confirmed in writing. Keeping to it.')
  RETURNING id INTO arr;
  INSERT INTO property.ar_arrangement_event (arrangement_id, kind, detail, officer_name) VALUES
    (arr, 'requested', 'Asked for an arrangement over the telephone.', 'Demonstration data'),
    (arr, 'approved', 'Approved at $100 a fortnight over the remaining balance.', 'Demonstration data'),
    (arr, 'payment', 'Five instalments received on or before the day each fell due.', 'Demonstration data');

  -- (b) THE SAME SITUATION, BROKEN. An arrangement was agreed and the
  --     instalments stopped. This debtor SHOULD be chased, and the register has
  --     to be able to tell the two apart at a glance.
  INSERT INTO property.ar_debtor
    (debtor_number, name, email, category_id, terms_days, delivery, is_active, notes)
  VALUES ('SD-900002', 'Demonstration Trade Waste Pty Ltd', 'accounts@example.test',
          cat, 30, 'email', true, 'Demonstration data. Arrangement agreed and then stopped paying.')
  RETURNING id INTO debtor;
  INSERT INTO property.ar_invoice
    (invoice_number, debtor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status)
  VALUES ('SDI-900002', debtor, current_date - 200, current_date - 170,
          'Trade waste charges, quarter ended', 2400, 240, 2640, 2140, 'part_paid');
  INSERT INTO property.ar_arrangement
    (arrangement_number, debtor_id, requested_at, source, instalment_amount, frequency,
     first_due_on, next_due_on, total_at_start, paid_since_start, status,
     approved_at, approved_by_name, broken_at, broken_reason, requested_note)
  VALUES (meta.next_sequence_value('AR_ARRANGEMENT_NUMBER'), debtor, now() - interval '150 days',
          'counter', 200, 'monthly', current_date - 140, current_date - 50, 2640, 500, 'broken',
          now() - interval '149 days', 'Demonstration data',
          now() - interval '20 days',
          'Three instalments missed and no contact after two telephone messages.',
          'We will clear it over a year.')
  RETURNING id INTO arr;
  INSERT INTO property.ar_arrangement_event (arrangement_id, kind, detail, officer_name) VALUES
    (arr, 'approved', 'Approved at $200 a month.', 'Demonstration data'),
    (arr, 'broken', 'Three instalments missed. Back on the recovery ladder at the step the debt had reached.',
     'Demonstration data');

  -- (c) AN INVOICE UNDER QUERY. The debtor has asked a question, not refused to
  --     pay, and until the council answers it this invoice does not age.
  INSERT INTO property.ar_debtor
    (debtor_number, name, email, category_id, terms_days, delivery, is_active, notes)
  VALUES ('SD-900003', 'Demonstration Sports Club', 'treasurer@example.test',
          cat, 30, 'email', true, 'Demonstration data. Has queried one invoice and paid the others.')
  RETURNING id INTO debtor;
  INSERT INTO property.ar_invoice
    (invoice_number, debtor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status)
  VALUES ('SDI-900003', debtor, current_date - 90, current_date - 60,
          'Ground hire, winter season', 900, 90, 990, 990, 'issued')
  RETURNING id INTO inv;
  INSERT INTO property.ar_invoice_query
    (query_number, invoice_id, debtor_id, raised_at, raised_how, question, raised_by_name, status)
  VALUES (meta.next_sequence_value('AR_QUERY_NUMBER'), inv, debtor, now() - interval '30 days',
          'email',
          'We were rained off on the 12th and the 19th and the ground was closed by the council both times. '
          || 'The invoice charges us for ten weeks and we played eight.',
          'The club treasurer', 'open');
  -- And a second invoice for the same club which is NOT queried, so the ladder
  -- can be seen chasing one and leaving the other alone.
  INSERT INTO property.ar_invoice
    (invoice_number, debtor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status)
  VALUES ('SDI-900004', debtor, current_date - 40, current_date - 10,
          'Canteen licence, annual', 400, 40, 440, 440, 'issued');
  -- THE POINT OF PUTTING THE TWO SIDE BY SIDE. The queried invoice is sixty
  -- days past due and would put this club at the final notice. It is left out,
  -- so the club sits on the first step for the canteen licence alone, which is
  -- the only thing it has actually been asked about and not answered.

  -- (d) A DEBTOR ON HOLD. A deceased estate. The council is not writing to this
  --     address, and the register says so with a review date rather than the
  --     debtor quietly vanishing from the run.
  INSERT INTO property.ar_debtor
    (debtor_number, name, email, category_id, terms_days, delivery, is_active, notes,
     hold_reason, held_at, held_by_name, hold_review_on)
  VALUES ('SD-900005', 'Demonstration Estate of a Late Ratepayer', NULL,
          cat, 30, 'post', true, 'Demonstration data.',
          'Deceased estate. Probate not yet granted; the solicitors have been written to once and have '
          || 'acknowledged. No further demands until probate.',
          now() - interval '40 days', 'Demonstration data', current_date + 50)
  RETURNING id INTO debtor;
  INSERT INTO property.ar_invoice
    (invoice_number, debtor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status)
  VALUES ('SDI-900006', debtor, current_date - 300, current_date - 270,
          'Cemetery interment right and interment fees', 3200, 0, 3200, 3200, 'issued');

  -- (e) THE DOLLAR TWENTY. Below the council's floor, so the ladder leaves it
  --     alone and the run REPORTS that it did, because a council that cannot see
  --     what it chose not to chase cannot tell that figure from a failure.
  INSERT INTO property.ar_debtor
    (debtor_number, name, email, category_id, terms_days, delivery, is_active, notes)
  VALUES ('SD-900007', 'Demonstration Library Borrower', 'borrower@example.test',
          cat, 30, 'email', true, 'Demonstration data. Owes less than it costs to chase.')
  RETURNING id INTO debtor;
  INSERT INTO property.ar_invoice
    (invoice_number, debtor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status)
  VALUES ('SDI-900007', debtor, current_date - 120, current_date - 90,
          'Replacement cost, one lost item', 1.20, 0, 1.20, 1.20, 'issued');

  -- (f) AN ORDINARY OVERDUE DEBTOR WITH NOTHING SPECIAL ABOUT THEM, well past
  --     the final notice, so there is something for the ladder to actually do.
  INSERT INTO property.ar_debtor
    (debtor_number, name, email, category_id, terms_days, delivery, is_active, notes)
  VALUES ('SD-900008', 'Demonstration Contractor', 'ap@example.test',
          cat, 30, 'email', true, 'Demonstration data. Overdue, no arrangement, no query, no hold.')
  RETURNING id INTO debtor;
  INSERT INTO property.ar_invoice
    (invoice_number, debtor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status)
  VALUES ('SDI-900008', debtor, current_date - 55, current_date - 25,
          'Reinstatement of a footpath opening', 1800, 180, 1980, 1980, 'issued');

  UPDATE property.ar_debtor d
     SET balance = COALESCE((SELECT sum(i.balance) FROM property.ar_invoice i
                              WHERE i.debtor_id = d.id AND i.status <> 'cancelled'), 0)
   WHERE d.debtor_number LIKE 'SD-9000%';

  /* ---- AND THE LEDGER HAS TO AGREE WITH THEM ---------------------------
   *
   * The sundry debtors control account is reconciled against the sum of the
   * debtor balances, by the AR module itself and by a check in the release
   * gate, and that reconciliation is not a nicety: it is the thing that tells a
   * council its subledger and its general ledger have not drifted apart.
   *
   * Every invoice raised through the product posts its own journal. These ones
   * are INSERTed straight into the table, because what they are for is to put
   * six recognisable situations on one screen rather than to exercise the
   * invoicing path, so they arrived with no journal behind them and the first
   * thing a council saw on the finance dashboard was its own ledger out by nine
   * thousand dollars.
   *
   * So the block closes by posting the one journal those invoices would
   * together have posted: the control account debited by exactly what the
   * demonstration debtors owe, against user charges and fees, which is where
   * hall hire, ground hire and trade waste belong. One journal rather than six
   * because it is an opening position and the narration says so. */
  SELECT COALESCE(sum(i.balance), 0) INTO demo_total
    FROM property.ar_invoice i
    JOIN property.ar_debtor d ON d.id = i.debtor_id
   WHERE d.debtor_number LIKE 'SD-9000%' AND i.status <> 'cancelled';

  /* AND IT IS POSTED AS AN OPENING JOURNAL, against accumulated surplus rather
     than against revenue, which is the shape seed 0024 established for exactly
     this. Two reasons, and the second one is the one that bit:
       the debts are an opening position and not this year's income, so putting
       them through user charges would have the demonstration council's income
       statement reporting nine and a half thousand dollars of hall hire it
       never earned;
       and an opening journal carries its financial year and period, which the
       income statement filters on and the balance sheet does not. A journal
       without them showed up in one and not the other, so the two stopped
       agreeing about the net result. */
  IF demo_total > 0 THEN
    SELECT id, code INTO fy, ynm FROM property.financial_year WHERE is_current LIMIT 1;
    IF fy IS NOT NULL THEN
      INSERT INTO property.gl_journal
        (journal_number, journal_date, financial_year_id, period_code, period_no, source,
         journal_type, status, narration, total_debit, total_credit, posted_by)
      SELECT 'OPEN-SD01', start_date, fy, ynm, 1, 'opening', 'system', 'posted',
             'Demonstration sundry debtors: the opening position of the six accounts the collections module ships '
             || 'with, so that the debtors control account reconciles against them.',
             demo_total, demo_total, 'System'
        FROM property.financial_year WHERE id = fy
      RETURNING id INTO jrn;
      INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration)
      SELECT jrn, a.id, demo_total, 0, 'Opening sundry debtors'
        FROM property.gl_account a WHERE a.code = '1210';
      INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration)
      SELECT jrn, a.id, 0, demo_total, 'Opening accumulated surplus'
        FROM property.gl_account a WHERE a.code = '3100';
    END IF;
  END IF;
END $$;
-- @demo-end
