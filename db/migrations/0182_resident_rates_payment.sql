-- =============================================================================
-- 0182_resident_rates_payment.sql — paying rates from the resident app.
--
-- Until now the app could show a ratepayer their balance, let them apply for
-- hardship and let them set up a direct debit — but not pay. The screen said
-- "coming soon", which was at least honest, and it was the largest remaining
-- gap in the resident journeys.
--
-- A rates payment is NOT a fee payment. Rates revenue is recognised when the
-- levy is raised, not when the money arrives, so a receipt posts to the RATES
-- ledger (property.assessment_transaction) and the rates GL posting run journals
-- it — exactly as a card payment taken at the counter does today. Routing a
-- resident card payment through the fee/AR payments register instead would post
-- the revenue a second time. So this adds nothing new to the money path: it
-- gives property.rate_receipt the few columns needed to record HOW a payment
-- arrived and WHO made it, so an online payment is auditable and refundable in
-- the same way a counter one is.
--
-- The card number itself is never stored, here or anywhere. Only the card type
-- and the last four digits, plus the gateway's own references — the same rule
-- the venue and fee payment paths follow.
--
-- Idempotent and council-agnostic.
-- =============================================================================

ALTER TABLE property.rate_receipt
  -- Where the payment came from. 'counter' is the default so every receipt
  -- already in the table keeps its meaning without a data migration.
  ADD COLUMN IF NOT EXISTS channel              text NOT NULL DEFAULT 'counter',
  -- Who paid, when it was a ratepayer paying for themselves. Null for a counter
  -- receipt keyed by an officer, which is the case for everything existing.
  ADD COLUMN IF NOT EXISTS paid_by_customer_id  uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  -- Card metadata only. Never the PAN, never the CVN.
  ADD COLUMN IF NOT EXISTS card_type            text,
  ADD COLUMN IF NOT EXISTS card_last4           text,
  ADD COLUMN IF NOT EXISTS gateway_code         text,
  ADD COLUMN IF NOT EXISTS gateway_reference    text,
  -- A card surcharge is charged to the cardholder but is NOT rates income, so it
  -- is recorded beside the receipt rather than added to the amount that clears
  -- the assessment. Getting that wrong would credit the ratepayer with money the
  -- council never received against their rates.
  ADD COLUMN IF NOT EXISTS surcharge_amount     numeric NOT NULL DEFAULT 0;

ALTER TABLE property.rate_receipt DROP CONSTRAINT IF EXISTS rate_receipt_channel_chk;
ALTER TABLE property.rate_receipt
  ADD CONSTRAINT rate_receipt_channel_chk CHECK (channel IN ('counter','portal','mail','bpay','direct_debit','other'));

-- Never store more of a card than the last four digits.
ALTER TABLE property.rate_receipt DROP CONSTRAINT IF EXISTS rate_receipt_last4_chk;
ALTER TABLE property.rate_receipt
  ADD CONSTRAINT rate_receipt_last4_chk CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$');

-- The resident's "my payments" list reads by payer, newest first.
CREATE INDEX IF NOT EXISTS idx_rate_receipt_payer
  ON property.rate_receipt (paid_by_customer_id, receipt_date DESC)
  WHERE paid_by_customer_id IS NOT NULL;
