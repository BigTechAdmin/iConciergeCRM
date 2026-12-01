-- =============================================================================
-- 0190_web_push.sql — Web Push as a fourth notification channel.
--
-- The council's messages already reach a resident three ways: in the app (the
-- record, always delivered), by email and by text. This adds the one a phone
-- actually announces — a Web Push notification to an installed progressive web
-- app — without an app store, a native build or a new dependency anywhere.
--
-- Two new tables and four widened CHECK constraints. Nothing else changes,
-- because push is deliberately layered onto the existing consent model rather
-- than beside it: the same categories, the same preferences, the same delivery
-- rows, the same job queue.
--
-- Idempotent and council-agnostic, like every migration here.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- WHY BOTH TABLES ARE IN `platform` AND NOT `property`
-- -----------------------------------------------------------------------------
-- The low-code query runtime enumerates the `property` schema and can publish a
-- list over any table in it (gated on a permission derived from the table name;
-- anything unclassified falls back to `lowcode.view`). That is the right default
-- for council business data, and it is exactly wrong for these two:
--
--   * `push_config` holds a PRIVATE KEY. Nothing that can read a table should be
--     able to read it, and the safest way to guarantee that is for the table not
--     to be visible to the mechanism at all.
--   * `push_subscription.endpoint` is a BEARER CAPABILITY. Anyone holding the
--     endpoint URL can POST to it; combined with the subscription's keys it is
--     the ability to put a notification on a named resident's lock screen. It is
--     closer to `platform.app_session` — which lives here for the same reason —
--     than to a customer's address.
--
-- The customer foreign key crosses schemas, which PostgreSQL is perfectly happy
-- with, and the customer-merge routine discovers referencing tables from
-- pg_constraint rather than a hand-kept list, so a merged resident's devices
-- move with them automatically.
-- -----------------------------------------------------------------------------

-- --- The council's VAPID identity ---------------------------------------------
-- ONE keypair per council, generated on first use and never rotated on its own.
--
-- This is the single most important row in the feature, because of what happens
-- if it changes. A browser binds a PushSubscription to the applicationServerKey
-- it was created with. Replace the keypair and every existing subscription is
-- permanently dead: each send returns 403, no resident is notified, and there is
-- no symptom anywhere except silence. So it lives in the council's own database,
-- where `Backup.bat` already dumps it and `Restore.bat` already restores it, and
-- where re-running Setup or replacing the program folder cannot touch it. An
-- environment variable would have been simpler to write and would have been lost
-- by the first operator who upgraded without re-setting it.
--
-- A singleton, like property.messaging_settings: one council, one identity.
CREATE TABLE IF NOT EXISTS platform.push_config (
  id           int PRIMARY KEY DEFAULT 1,
  -- base64url of the uncompressed P-256 point (0x04 || X || Y). This exact
  -- string is handed to the browser as `applicationServerKey`.
  public_key   text,
  -- base64url of the private scalar. Never leaves the server, never appears in
  -- an API response, never logged.
  private_key  text,
  -- RFC 8292 `sub`: how a push service contacts the sender. A mailto: or an
  -- https: URL; anything else is rejected by the services.
  subject      text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT push_config_singleton CHECK (id = 1)
);
INSERT INTO platform.push_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- --- One row per DEVICE, not per resident -------------------------------------
-- A resident has a phone, a tablet and a desktop, and each browser mints its own
-- subscription with its own keys. Modelling this per customer would mean the
-- second device silently replaced the first, so a resident who installed the app
-- on their laptop would stop being notified on the phone they actually carry.
CREATE TABLE IF NOT EXISTS platform.push_subscription (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id    uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  -- The push service's URL for this browser. Sensitive: see the note above.
  endpoint       text NOT NULL,
  -- sha256 of the endpoint, hex. The unique index is on THIS rather than on the
  -- endpoint itself: endpoints are long and their length is set by somebody
  -- else's service, and a btree index entry has a hard 2704-byte ceiling. A
  -- resubscribing browser produces the same endpoint, so this is what turns a
  -- re-subscribe into an update instead of a duplicate row.
  endpoint_hash  text NOT NULL,
  -- The browser's own ECDH public key and auth secret, base64url as it sent
  -- them. Together with the endpoint they are the whole capability.
  p256dh         text NOT NULL,
  auth           text NOT NULL,
  -- What the resident calls this device, so the settings screen can say
  -- "iPhone — added 12 March" and they can remove the one they no longer have.
  -- Resident-supplied and shown only to them; never a user-agent string, which
  -- is a fingerprint we have no reason to keep.
  device_label   text,
  -- The push service's own expiry, when it gives one (`PushSubscription
  -- .expirationTime`). Usually null.
  expires_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- Touched every time the app confirms the subscription is still live, which is
  -- how a subscription silently dropped by a browser that never came back is
  -- eventually pruned.
  last_seen_at   timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz,
  -- The last thing the push service said, for the one support question this
  -- feature generates ("why did my phone stop buzzing?").
  last_error     text,
  failure_count  int NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_push_subscription_endpoint
  ON platform.push_subscription (endpoint_hash);
CREATE INDEX IF NOT EXISTS idx_push_subscription_customer
  ON platform.push_subscription (customer_id);
-- The prune sweep reads by age; without this it seq-scans a table that is one
-- row per device per resident in the LGA.
CREATE INDEX IF NOT EXISTS idx_push_subscription_last_seen
  ON platform.push_subscription (last_seen_at);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_push_config_ts') THEN
    CREATE TRIGGER trg_push_config_ts BEFORE INSERT OR UPDATE
      ON platform.push_config FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 'push' joins the channel vocabulary.
-- -----------------------------------------------------------------------------
-- Four constraints written by 0183/0184 enumerate the channels. Each is dropped
-- and re-added rather than altered, which is how every constraint in this
-- migration set is maintained and keeps the file re-runnable.
ALTER TABLE property.notification_category DROP CONSTRAINT IF EXISTS notification_category_channels_chk;
ALTER TABLE property.notification_category
  ADD CONSTRAINT notification_category_channels_chk
  -- inapp stays mandatory and is still not opt-out-able. push is optional and
  -- additional, exactly like email and SMS.
  CHECK (default_channels <@ ARRAY['inapp','email','sms','push']::text[]);

ALTER TABLE property.notification_message DROP CONSTRAINT IF EXISTS notification_message_channels_chk;
ALTER TABLE property.notification_message
  ADD CONSTRAINT notification_message_channels_chk
  CHECK (channels IS NULL OR channels <@ ARRAY['inapp','email','sms','push']::text[]);

ALTER TABLE property.notification_delivery DROP CONSTRAINT IF EXISTS notification_delivery_channel_chk;
ALTER TABLE property.notification_delivery
  ADD CONSTRAINT notification_delivery_channel_chk CHECK (channel IN ('inapp','email','sms','push'));

ALTER TABLE property.notification_channel_preference DROP CONSTRAINT IF EXISTS notification_channel_pref_chk;
ALTER TABLE property.notification_channel_preference
  ADD CONSTRAINT notification_channel_pref_chk CHECK (channel IN ('email','sms','push'));

-- -----------------------------------------------------------------------------
-- What push defaults to, on a database that already has a catalogue.
-- -----------------------------------------------------------------------------
-- Service updates get push; the broadcast categories do not. The reasoning is
-- the same as the one that gave service updates email and left road closures
-- without it, only sharper, because push is the most interruptive channel of the
-- four: it lands on a locked screen, unasked, in whatever room the resident
-- happens to be in.
--
--   * "Your request has been allocated to a crew" is the resident's own business
--     with the council. They lodged the request; being told what happened to it
--     is why they turned push on.
--   * "Bridge Street is closed on Tuesday" going to every subscribed phone in
--     the LGA is how an app gets uninstalled. A council can switch it on per
--     category, and a resident can too — it is one switch on the settings screen
--     — but it is not what either gets by default.
--
-- None of this reaches anybody who has not granted their browser permission and
-- subscribed a device. Until then the channel has nowhere to go and every send
-- is recorded as `skipped`, which is the honest answer rather than a silent one.
--
-- Narrowed to rows that still hold the shipped value, so a council that has
-- already chosen its channels is never overwritten. Seed 0084 does the same for
-- a fresh install, where migrations run before there is a catalogue to update.
UPDATE property.notification_category
   SET default_channels = ARRAY['inapp','email','push']::text[]
 WHERE code = 'service_updates'
   AND default_channels = ARRAY['inapp','email']::text[];
