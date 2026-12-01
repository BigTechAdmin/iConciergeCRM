-- =============================================================================
-- 0110_ap_withholding_gl.sql — post no-ABN withholding as a real GL liability.
-- When an AP payment is made to a supplier that quoted no ABN (and is not
-- exempt), 47% is withheld: the bill is settled in full (Dr Creditors Control),
-- the supplier is paid the net (Cr Cash at Bank), and the withheld amount is
-- credited to a PAYG Withholding Payable liability owed to the ATO. Idempotent.
-- =============================================================================

-- PAYG Withholding Payable — the amount withheld from suppliers, owed to the ATO.
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code)
VALUES ('2210', 'PAYG Withholding Payable', 'liability', 'credit', false, 83, '2000')
ON CONFLICT (code) DO NOTHING;

-- Record the withheld amount and the net cash paid on each payment.
ALTER TABLE property.ap_payment
  ADD COLUMN IF NOT EXISTS withheld numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_paid numeric;

-- Existing payments had nothing withheld — net paid equals the amount.
UPDATE property.ap_payment SET net_paid = amount WHERE net_paid IS NULL;
