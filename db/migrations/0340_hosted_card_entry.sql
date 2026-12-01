-- =============================================================================
-- 0340  HOSTED CARD ENTRY: A BANK APPROVAL IS USED ONCE
--
-- Requirements list v0.1, BR-14. With the card entered on the bank's own page
-- (BPOINT's payment page), a payment is two calls to the module's own route:
-- one that opens the bank's page, and one, after the bank has approved it,
-- that posts the receipt. The approval has to be usable exactly once, or the
-- same approval could post two receipts. consumed_at is that once.
-- =============================================================================

ALTER TABLE property.gateway_request ADD COLUMN IF NOT EXISTS consumed_at timestamptz;
