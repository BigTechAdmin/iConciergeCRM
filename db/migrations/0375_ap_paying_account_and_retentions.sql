-- =============================================================================
-- 0375  THE BANK ACCOUNT AN AP PAYMENT IS PAID FROM, AND RETENTIONS PAID BACK
--       THROUGH ACCOUNTS PAYABLE
--
-- Requirements list v0.1, Release 2, M07 WP02.14.
--
-- An AP payment, or a payment run, can name the bank account it is paid from
-- (the trust or bond account for a bond refund, say). It must be an active
-- asset account; it defaults to the municipal bank, 1100, as before. A cash
-- retention or deposit released on a contract can be paid back as an AP bill
-- to the contractor, debiting the account the money was held in.
-- =============================================================================
ALTER TABLE property.ap_payment ADD COLUMN IF NOT EXISTS bank_account_code text NOT NULL DEFAULT '1100';
ALTER TABLE property.contract_security
  ADD COLUMN IF NOT EXISTS held_account_code text,
  ADD COLUMN IF NOT EXISTS ap_invoice_id uuid REFERENCES property.ap_invoice(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS bill_number text;
