/* =============================================================================
 * 0436 EFTPOS AT THE COUNTER THROUGH LINKLY (BR-23)
 *
 * The cashier sends the amount to the PIN pad on the counter, the customer
 * taps or inserts their card, and the bank's answer comes back to LGERP: on
 * approval the receipt is written with the tender EFTPOS and the bank's
 * references; a decline or a cancel writes nothing. LGERP never sees a card
 * number (Linkly returns a masked one) and holds no card data.
 *
 * Linkly Cloud: each PIN pad is paired once with the council's Linkly Cloud
 * login and the code the PIN pad shows; that gives a secret (sealed here; the
 * login password is never stored) from which a short-lived token is asked for
 * whenever one is needed. Off by default.
 *
 *   eftpos_settings    switched on or not, sandbox or production, the Linkly
 *                      endpoints, and LGERP's POS identity.
 *   eftpos_terminal    each paired PIN pad: its name, the counter it is on,
 *                      the sealed secret.
 *   eftpos_transaction each amount sent to a PIN pad, its session id (Linkly's
 *                      key for finding it again after a lost connection), the
 *                      bank's answer, and the receipts it paid.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.eftpos_settings (
  id             int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled        boolean NOT NULL DEFAULT false,
  environment    text NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox','production')),
  auth_base      text,
  rest_base      text,
  pos_id         uuid NOT NULL DEFAULT gen_random_uuid(),
  updated_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.eftpos_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.eftpos_terminal (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           text NOT NULL UNIQUE,
  location_id    uuid,
  secret         text,                -- sealed (identity/secret-vault)
  paired_at      timestamptz,
  paired_by      uuid,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.eftpos_transaction (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id     uuid NOT NULL UNIQUE,
  terminal_id    uuid NOT NULL REFERENCES property.eftpos_terminal(id),
  txn_type       text NOT NULL DEFAULT 'P' CHECK (txn_type IN ('P','R')),
  amount_cents   int NOT NULL CHECK (amount_cents > 0),
  txn_ref        text NOT NULL,
  refund_of      uuid REFERENCES property.eftpos_transaction(id),
  status         text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','approved','declined','cancelled','unknown','failed')),
  response_code  text,
  response_text  text,
  card_type      text,
  pan_masked     text,
  auth_code      text,
  rrn            text,
  stan           text,
  rfn            text,
  host_ref       text,
  last_error     text,
  used_by        uuid,                -- the counter transaction it paid
  used_at        timestamptz,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  answered_at    timestamptz,
  CONSTRAINT eftpos_pan_masked_chk CHECK (pan_masked IS NULL OR pan_masked !~ '\d{7,}')
);
CREATE INDEX IF NOT EXISTS idx_eftpos_tx_terminal ON property.eftpos_transaction(terminal_id, created_at DESC);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['eftpos_transaction'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
