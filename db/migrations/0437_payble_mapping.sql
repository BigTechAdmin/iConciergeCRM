/* =============================================================================
 * 0437 PAYBLE'S MESSAGE SHAPE IS A SETTING, NOT CODE (WP17.03, WP17.13)
 *
 * The webhook was written to the shape LGERP expected Payble to send, "to be
 * confirmed against the council's Payble account". What Payble actually sends
 * (the field names, dollars or cents, how the signature is written) is now set
 * on the Payble connection, so confirming it is a matter of entering what
 * Payble's account shows, not a new release. The defaults are what LGERP has
 * always read, so nothing changes for a council until it changes them.
 * ========================================================================== */
ALTER TABLE property.payble_config ADD COLUMN IF NOT EXISTS field_map jsonb NOT NULL
  DEFAULT '{"id":"id","reference":"reference","amount":"amount","paidAt":"paidAt","type":"type"}'::jsonb;
ALTER TABLE property.payble_config ADD COLUMN IF NOT EXISTS amount_unit text NOT NULL DEFAULT 'dollars';
ALTER TABLE property.payble_config ADD COLUMN IF NOT EXISTS signature_header text NOT NULL DEFAULT 'x-payble-signature';
ALTER TABLE property.payble_config ADD COLUMN IF NOT EXISTS signature_scheme text NOT NULL DEFAULT 'timestamped';
DO $$ BEGIN
  ALTER TABLE property.payble_config DROP CONSTRAINT IF EXISTS payble_amount_unit_chk;
  ALTER TABLE property.payble_config ADD CONSTRAINT payble_amount_unit_chk CHECK (amount_unit IN ('dollars','cents'));
  ALTER TABLE property.payble_config DROP CONSTRAINT IF EXISTS payble_signature_scheme_chk;
  ALTER TABLE property.payble_config ADD CONSTRAINT payble_signature_scheme_chk CHECK (signature_scheme IN ('timestamped','hex_body','base64_body'));
END $$;
