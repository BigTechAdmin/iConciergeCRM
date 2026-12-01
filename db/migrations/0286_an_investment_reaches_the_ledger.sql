-- =============================================================================
-- 0286_an_investment_reaches_the_ledger.sql
--
-- THE INVESTMENT REGISTER WAS NOT CONNECTED TO THE GENERAL LEDGER.
--
-- property.investment (0094) records every term deposit a council holds, which
-- is what s625 of the Local Government Act and the Ministerial Investment Order
-- require. Interest received posts to the ledger. The PRINCIPAL never did:
-- placing a deposit wrote a register row and no journal, and maturing one wrote
-- a status and no journal.
--
-- So the balance sheet's "Cash - Investments" (1150) only ever held whatever the
-- opening journal put there at cutover. Measured on the demonstration data:
--
--     the register said      $8,250,000 actively invested
--     the balance sheet said $5,000,000
--
-- and a $2,000,000 placement followed by its maturity moved neither figure. It
-- is right on the day a council goes live and wrong from the first new deposit,
-- which is the worst shape a reporting fault can have: nobody checks it again.
--
-- The column that says where it was MEANT to go has been on the table since
-- 0094 and was never read: `gl_account_code`, defaulting to 1150.
--
-- This migration adds the two journal links the posting needs, matching
-- property.borrowing — the mirror-image register, which has posted its drawdown
-- since the day it was written and whose self-test asserts it.
-- =============================================================================

ALTER TABLE property.investment
  ADD COLUMN IF NOT EXISTS placement_journal_id uuid REFERENCES property.gl_journal(id),
  ADD COLUMN IF NOT EXISTS closure_journal_id   uuid REFERENCES property.gl_journal(id);

COMMENT ON COLUMN property.investment.placement_journal_id IS
  'The journal that moved the principal out of cash and into the investment '
  'asset account when this deposit was placed (Dr gl_account_code / Cr 1100). '
  'NULL on an investment loaded by a migration, whose principal is already '
  'inside the opening balance - see investments.service.ts, postPlacement.';

COMMENT ON COLUMN property.investment.closure_journal_id IS
  'The journal that brought the principal back to cash when this investment '
  'matured or was redeemed (Dr 1100 / Cr gl_account_code).';
