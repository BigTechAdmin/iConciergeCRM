-- =============================================================================
-- 0307_payment_gateways.sql — more than one bank, and a credential that is not
-- sitting in clear text in every backup.
--
-- Three things happen here, and the second is a security fix rather than a
-- feature.
--
-- =============================================================================
-- 1. THE CREDENTIAL COMES OUT OF THE JSONB BLOB AND GETS ENCRYPTED
-- =============================================================================
-- The gateway's password lived at `config->>'password'`, as plaintext, in a
-- jsonb column. Every other stored secret in this product — the single sign-on
-- client secret, the outgoing mail password, the Microsoft Graph client secret,
-- the AI provider key, the Apple and Google push credentials, every staff and
-- resident second-factor seed — is sealed by the secret vault with a key that is
-- NOT in the database, specifically so that a stolen database backup is not a
-- stolen set of credentials.
--
-- The payment gateway credential was the only one left out. It is also the worst
-- one to lose: the others let an attacker read things or send things, and this
-- one lets them TAKE MONEY from residents' cards through the council's own
-- merchant facility, which the council is liable for and which would not look
-- out of place in the bank's reporting until the chargebacks arrived.
--
-- So it moves to its own column, `api_secret`, and joins the vault's list of
-- protected values. The move is done here; the sealing is done by the vault's
-- own sweep on the next start, which is why this migration clears
-- `platform.secret_state.migrated_at`.
--
-- Clearing that marker is the mechanism migration 0196 established when the
-- Planning Portal key became the sixth protected value, and it is needed for the
-- same reason: the sweep runs ONCE per database and stamps the marker, so a
-- secret added to the list after a council has already upgraded would never be
-- swept at all and a perfectly good credential would read as unreadable forever.
-- It is safe and idempotent, because the sweep skips any value that is already
-- sealed: re-running it re-seals nothing and simply picks up what is new.
--
-- Worth saying out loud since this is now the third migration to do it: ADDING A
-- PROTECTED VALUE MEANS CLEARING THIS MARKER. There is nothing in the code that
-- will remind whoever adds the twelfth one.
--
-- The plaintext is then REMOVED from `config` in the same statement that copies
-- it. Leaving it behind "just in case" would mean the fix did nothing, because
-- the thing being fixed is that the value is readable in a backup.
--
-- =============================================================================
-- 2. ROOM FOR GATEWAYS THAT ARE NOT BPOINT
-- =============================================================================
-- The endpoint, the username and the public key were all inside the same jsonb
-- blob, which was fine while there was one gateway and one shape. There are now
-- three, and they need different things: PayWay has a publishable key that is
-- deliberately safe to put in a web page, NAB Transact has a merchant code that
-- is not the merchant number, BPOINT has a username that forms half of a
-- pipe-separated credential. Columns, so a constraint can be put on them and so
-- the settings screen can tell a required field from an optional one.
--
-- PayWay and NAB Transact are seeded as INACTIVE and in simulator mode. A seeded
-- gateway that arrived switched on and pointed at a bank would be a payment
-- route a council never asked for.
--
-- =============================================================================
-- 3. A LEDGER OF WHAT WE ASKED THE BANK, WRITTEN BEFORE WE ASK
-- =============================================================================
-- `property.gateway_request` is the row that makes the money safe, and it is the
-- part of this migration that is not obvious.
--
-- Every expensive payments bug lives in the gap between "we asked the bank" and
-- "we wrote down what the bank said". A timeout that gets retried becomes two
-- charges. A browser closed between the authorisation and the receipt becomes
-- money taken with no record of what it paid for. A result posted back twice
-- becomes two receipts for one payment. None of those can be fixed afterwards
-- from the payment register, because the payment register only ever learns about
-- payments that finished.
--
-- So: one row per ATTEMPT, written before any card is involved, carrying our own
-- unique reference, our own idempotency key, and a status. The status transition
-- into 'authorising' is the lock — a conditional update only one caller can win —
-- and only the winner may talk to the bank. A row found sitting in 'authorising'
-- means the bank was asked and the answer never arrived, which is NOT a decline
-- and must never be retried as one; it is settled by asking the bank what
-- happened.
--
-- Idempotent and council-agnostic.
-- =============================================================================

-- --- 1. Credential and endpoint columns -------------------------------------
ALTER TABLE property.payment_gateway
  -- The endpoint. Validated as a configured https URL on save AND again at the
  -- moment anything is sent to it, because a restored or hand-edited row reaches
  -- this column without passing through the settings screen.
  ADD COLUMN IF NOT EXISTS api_url        text,
  -- The non-secret half of the credential: BPOINT's username, NAB Transact's
  -- merchant code. Not a secret, and treating it as one would only mean an
  -- administrator could not see what they had typed.
  ADD COLUMN IF NOT EXISTS api_username   text,
  -- The credential that can take money. A sealed envelope from the secret vault,
  -- never returned by any endpoint, never logged.
  ADD COLUMN IF NOT EXISTS api_secret     text,
  -- PayWay's publishable key. Deliberately NOT a secret: it goes into the
  -- resident's web page, where it can tokenise a card and do nothing else. Kept
  -- in its own column rather than beside the secret one precisely so that the
  -- difference is visible in the schema.
  ADD COLUMN IF NOT EXISTS api_publishable text;

COMMENT ON COLUMN property.payment_gateway.api_secret IS
  'The gateway credential that can take money, sealed by the secret vault (see apps/api/src/identity/secret-store.ts, slot payments.gatewaySecret). Never select this column into anything a request can return.';
COMMENT ON COLUMN property.payment_gateway.api_publishable IS
  'The gateway''s PUBLIC key, where it has one. Safe in a browser by design: it can tokenise a card and nothing else. Not a secret and not sealed.';

-- Move what is already there out of the jsonb blob, and take the plaintext with
-- it. COALESCE so a row that has already been moved is not overwritten with a
-- null on a re-run.
UPDATE property.payment_gateway
   SET api_url      = COALESCE(api_url,      config->>'apiUrl'),
       api_username = COALESCE(api_username,  config->>'username'),
       api_secret   = COALESCE(api_secret,    config->>'password'),
       config       = (config - 'password' - 'username' - 'apiUrl')
 WHERE config ?| ARRAY['password','username','apiUrl'];

-- Ask the vault to sweep again on the next start, so the credential just moved
-- above is sealed. Skips anything already sealed, so this is safe to re-run.
UPDATE platform.secret_state SET migrated_at = NULL WHERE id = 1;

-- --- 2. The gateways themselves ---------------------------------------------
-- Inactive and in simulator mode. A council switches one on after it has run a
-- sandbox payment with its own bank's test credentials, which is a step nothing
-- in software can do for them.
INSERT INTO property.payment_gateway (code, name, is_active, is_default, mode) VALUES
  ('PAYWAY',      'PayWay (St George / Westpac)', false, false, 'simulator'),
  ('NABTRANSACT', 'NAB Transact',                 false, false, 'simulator')
ON CONFLICT (code) DO NOTHING;

-- --- 3. The request ledger ---------------------------------------------------
CREATE TABLE IF NOT EXISTS property.gateway_request (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway_code      text NOT NULL,
  -- OUR reference, unique, and the thing the bank is told to quote back. It is
  -- deliberately not the caller's reference: an assessment number repeats across
  -- every payment that assessment ever takes, so it cannot identify one attempt.
  reference         text NOT NULL,
  -- What the calling module calls it. Reaches the bank narrative and the
  -- cardholder's statement; identifies nothing on its own.
  caller_reference  text,
  -- Which part of the product asked. Not a foreign key on purpose: six modules
  -- take payments and a seventh will, and a CHECK constraint listing them would
  -- have to be migrated every time one is added.
  purpose           text NOT NULL,
  module_code       text,
  source_record_id  uuid,
  customer_id       uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  amount            numeric NOT NULL,
  surcharge_amount  numeric NOT NULL DEFAULT 0,
  currency          text NOT NULL DEFAULT 'AUD',
  crn               text,
  -- Ours, for the gateways that honour one. PayWay returns the ORIGINAL result
  -- for a repeated key rather than charging again, which is the only thing that
  -- makes a retry safe.
  idempotency_key   text NOT NULL,
  status            text NOT NULL DEFAULT 'created',
  attempts          integer NOT NULL DEFAULT 0,
  -- What the bank said, once it has said anything.
  bank_receipt      text,
  bank_trans_no     text,
  auth_code         text,
  response_code     text,
  response_text     text,
  card_type         text,
  card_last4        text,
  settlement_date   text,
  -- The receipt this request produced, once it has produced one. Nullable
  -- because the row exists before the receipt does, which is the whole point.
  payment_transaction_id uuid REFERENCES property.payment_transaction(id) ON DELETE SET NULL,
  rate_receipt_id   uuid,
  authorised_at     timestamptz,
  completed_at      timestamptz,
  -- A request that is never completed stops being usable rather than sitting
  -- there as a payment somebody can make next year for last year's amount.
  expires_at        timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid REFERENCES platform.app_user(id),
  CONSTRAINT gateway_request_status_chk CHECK (status IN
    ('created','capturing','authorising','approved','declined','failed','abandoned','reconciled')),
  -- Never zero and never negative: a request for nothing is a bug upstream, and
  -- a negative one is a refund wearing a payment's clothes.
  CONSTRAINT gateway_request_amount_chk CHECK (amount > 0),
  CONSTRAINT gateway_request_surcharge_chk CHECK (surcharge_amount >= 0),
  -- The same rule the payment register carries, for the same reason: there is no
  -- column in this product a card number fits in, and this one is four digits.
  CONSTRAINT gateway_request_last4_chk CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$')
);

-- The reference identifies ONE attempt, so it is unique, so a replayed
-- completion cannot create a second one.
CREATE UNIQUE INDEX IF NOT EXISTS uq_gateway_request_reference
  ON property.gateway_request (reference);
-- One idempotency key per gateway. Two requests sharing a key against the same
-- merchant facility would have PayWay return the first one's result for the
-- second one's money.
CREATE UNIQUE INDEX IF NOT EXISTS uq_gateway_request_idem
  ON property.gateway_request (gateway_code, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_gateway_request_status
  ON property.gateway_request (status, created_at DESC);
-- The reconciliation sweep's own query: everything handed to a bank that never
-- came back. Partial, because in a healthy system this is empty and a full index
-- would be almost entirely dead weight.
CREATE INDEX IF NOT EXISTS idx_gateway_request_unanswered
  ON property.gateway_request (created_at)
  WHERE status IN ('authorising','capturing','created');
CREATE INDEX IF NOT EXISTS idx_gateway_request_customer
  ON property.gateway_request (customer_id, created_at DESC)
  WHERE customer_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_gateway_request_ts ON property.gateway_request;
CREATE TRIGGER trg_gateway_request_ts BEFORE INSERT OR UPDATE ON property.gateway_request
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON TABLE property.gateway_request IS
  'One row per attempt to take one payment at a gateway, written BEFORE the bank is asked. The status transition into ''authorising'' is a conditional update only one caller can win, and only the winner may talk to the bank — which is what stops a retried request charging a resident twice. A row left in ''authorising'' means the answer never arrived: it is not a decline and must be settled by asking the bank, never by retrying.';
