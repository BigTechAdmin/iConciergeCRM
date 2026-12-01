-- =============================================================================
-- 0099_borrowing_gl.sql
--
-- Recognise loan drawdowns in the general ledger. When a loan is raised through
-- the system it posts a drawdown journal (Dr Cash at Bank / Cr Borrowings), so
-- the borrowings register reconciles to the GL borrowings account. Repayments
-- already post (Dr Borrowings / Dr Borrowing Costs / Cr Cash). Idempotent.
-- =============================================================================

ALTER TABLE property.borrowing
  ADD COLUMN IF NOT EXISTS drawdown_journal_id uuid;
