-- =============================================================================
-- 0097_fund_accounting.sql
--
-- Fund dimension on the general ledger. NSW councils must ring-fence General,
-- Water, Sewer and Domestic Waste Management (DWM) as separate funds with no
-- cross-subsidy. Each journal carries a fund; because every journal balances,
-- each fund balances independently, so a fund-level trial balance and fund-level
-- statements fall out naturally. Inter-fund movements are posted as two journals
-- (one per fund). Existing journals default to the General fund. Idempotent.
-- =============================================================================

ALTER TABLE property.gl_journal
  ADD COLUMN IF NOT EXISTS fund text NOT NULL DEFAULT 'general';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gl_journal_fund_chk') THEN
    ALTER TABLE property.gl_journal ADD CONSTRAINT gl_journal_fund_chk CHECK (fund IN ('general','water','sewer','dwm'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_gl_journal_fund ON property.gl_journal (fund);
