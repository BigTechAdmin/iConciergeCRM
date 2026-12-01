-- =============================================================================
-- 0140_payment_gateway_bpoint.sql — wire the BPOINT (Commonwealth Bank) gateway.
--
-- Adds an operating `mode` to each gateway so a council can run the integration
-- in a safe **simulator** (no money moves, deterministic approve/decline for
-- testing the end-to-end flow) or **live** (real BPOINT API calls) mode. The
-- BPOINT connection settings (API URL, merchant number, username, password,
-- currency) live in the existing `config` jsonb column. Card numbers and CVNs
-- are NEVER stored — only the card type and last 4 land on the receipt.
-- =============================================================================

ALTER TABLE property.payment_gateway
  ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'simulator';   -- simulator | live

DO $$ BEGIN
  ALTER TABLE property.payment_gateway
    ADD CONSTRAINT payment_gateway_mode_chk CHECK (mode IN ('simulator','live'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Make sure the BPOINT gateway exists, is the default, and carries a sensible
-- config skeleton. Starts in simulator mode so payments can be validated
-- immediately without real credentials; switch to live once creds are entered.
INSERT INTO property.payment_gateway (code, name, is_active, is_default, mode)
VALUES ('BPOINT', 'BPOINT (Commonwealth Bank)', true, true, 'simulator')
ON CONFLICT (code) DO NOTHING;

UPDATE property.payment_gateway
   SET config = coalesce(config, '{}'::jsonb) || jsonb_build_object(
         'apiUrl',   coalesce(config->>'apiUrl',   'https://www.bpoint.com.au/webapi/v3'),
         'currency', coalesce(config->>'currency', 'AUD')
       )
 WHERE code = 'BPOINT';
