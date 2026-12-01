-- =============================================================================
-- 0211_native_push.sql — Apple and Google push, alongside Web Push, not instead.
--
-- WHY THIS EXISTS
-- -----------------------------------------------------------------------------
-- NATIVE-APP.md says the single thing a native build genuinely buys is iOS push
-- that works without a ritual: on iOS, Web Push only works after the resident has
-- tapped Share → Add to Home Screen, and there is no API that lets the app detect
-- that or ask for it. So push is the reason the store builds exist, which makes
-- it the part that has to be right.
--
-- 0190 added Web Push. This adds the two transports a store build uses — APNs for
-- iOS and FCM HTTP v1 for Android — WITHOUT changing anything about consent,
-- delivery rows, categories, preferences or the job queue. There is still exactly
-- ONE push channel in `notification_delivery.channel`. What changes is only HOW
-- the bytes get to the handset.
--
-- THREE FACTS THIS FILE HAS TO ENCODE
-- -----------------------------------------------------------------------------
--   1. THE PWA DOES NOT GO AWAY. It is how a desktop resident, or one who cannot
--      or will not install from a store, reaches the council. So a resident may
--      legitimately hold registrations on more than one transport at once, and
--      the shape below has to carry all of them.
--
--   2. THAT MEANS DUPLICATES ARE POSSIBLE, and a duplicate is not a cosmetic
--      problem — the same council notice arriving twice on one phone is the exact
--      behaviour that gets an app deleted. The rule that prevents it is written
--      ONCE, in the view `platform.v_push_target` at the bottom of this file, and
--      both the sender and the "how many devices did this reach" count read it.
--      Two implementations of that rule would drift; one cannot.
--
--   3. A COUNCIL WITH NO APPLE OR GOOGLE CREDENTIALS MUST BEHAVE EXACTLY AS IT
--      DOES TODAY. That is not a code path anybody has to remember: the view
--      JOINS device rows to a credential row, so with no credential configured
--      there are no native targets, every web subscription is returned unchanged,
--      and the send path cannot tell that this migration ran.
--
-- Idempotent and council-agnostic, like every migration here.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- The council's Apple and Google credentials.
-- -----------------------------------------------------------------------------
-- ONE ROW PER TRANSPORT, and both rows exist from the moment this runs, holding
-- nothing. That is deliberate: the settings screen then always has something to
-- render ("not configured"), and the view below always has a row to join to,
-- rather than the sending path having to distinguish "no row" from "empty row".
--
-- WHY THE SECRET IS ONE COLUMN AND NOT SEVERAL. Apple's credential is a `.p8`
-- containing a PKCS#8 EC private key; Google's is the `private_key` out of a
-- service-account JSON, an RSA key in the same PEM shape. Both are ONE PEM
-- blob, both are sealed by `identity/secret-vault.ts` exactly as the mail
-- password and the SSO client secret are, and both are bound by AAD to
-- (council, platform.push_credential, credential, <transport>) — so a ciphertext
-- lifted from one council's database, or from the FCM row into the APNs row,
-- fails to open rather than silently authenticating as somebody else.
--
-- Everything else here is IDENTIFYING, not secret: a key id, a team id, a bundle
-- identifier, a project id, a service-account address. They are printed in the
-- Apple and Google consoles and they are what makes a misconfiguration
-- diagnosable, so they are stored in the clear and shown on the settings screen.
CREATE TABLE IF NOT EXISTS platform.push_credential (
  transport         text PRIMARY KEY CHECK (transport IN ('apns', 'fcm')),
  -- A council can switch a transport off without deleting the credential, which
  -- is what you want at 9pm when something is sending wrongly.
  is_active         boolean NOT NULL DEFAULT true,

  -- --- Apple (APNs, token-based authentication) ---
  -- The `kid` of the .p8, from the Apple Developer portal.
  apns_key_id       text,
  -- The 10-character Apple team id. Becomes the JWT's `iss`.
  apns_team_id      text,
  -- The app's bundle identifier. Sent as `apns-topic`, and Apple rejects a
  -- request whose topic does not match the certificate/key's app — which is a
  -- 400 that reads like a bad device token.
  apns_topic        text,
  -- 'production' (api.push.apple.com) or 'sandbox' (api.sandbox.push.apple.com).
  -- These are DIFFERENT HOSTS holding DIFFERENT TOKEN NAMESPACES. A production
  -- token sent to the sandbox host comes back `BadDeviceToken`, which looks
  -- exactly like a dead handset — so the environment is recorded here AND on
  -- each device row, and the sending code refuses to treat BadDeviceToken as a
  -- reason to delete a resident's registration.
  apns_environment  text CHECK (apns_environment IN ('sandbox', 'production')),

  -- --- Google (FCM HTTP v1) ---
  -- The legacy server-key API is deprecated and is deliberately not modelled
  -- here: there is no column it could be stored in.
  fcm_project_id    text,
  fcm_client_email  text,
  -- Where the OAuth2 assertion is exchanged for an access token. Comes out of
  -- the service-account JSON's `token_uri`; stored rather than hard-coded
  -- because that is the field Google would move.
  fcm_token_uri     text,

  -- The sealed PEM. NEVER returned to a browser: see push-admin.controller.ts,
  -- which follows the shape `GET /api/email/settings` was rewritten into.
  credential        text,

  -- The operational half. "It stopped working three weeks ago" is the support
  -- call this feature generates, and these three columns are the answer to it.
  last_ok_at        timestamptz,
  last_error        text,
  last_error_at     timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform.push_credential (transport, apns_environment)
VALUES ('apns', 'production') ON CONFLICT (transport) DO NOTHING;
INSERT INTO platform.push_credential (transport)
VALUES ('fcm') ON CONFLICT (transport) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_push_credential_ts') THEN
    CREATE TRIGGER trg_push_credential_ts BEFORE INSERT OR UPDATE
      ON platform.push_credential FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- One row per NATIVE app installation.
-- -----------------------------------------------------------------------------
-- In `platform`, not `property`, for exactly the reason 0190 gives for
-- push_subscription: a device token is a BEARER CAPABILITY. Anyone holding it,
-- together with the council's Apple key, can put a notification on a named
-- resident's lock screen. It has no business being enumerable by the low-code
-- query runtime, and it is never returned by any API.
CREATE TABLE IF NOT EXISTS platform.push_device (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id    uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  transport      text NOT NULL CHECK (transport IN ('apns', 'fcm')),
  -- The token itself. Apple's is 64 hex characters today and has changed length
  -- before; Google's is an opaque string of a couple of hundred characters. Both
  -- are stored as given.
  token          text NOT NULL,
  -- sha256 of the token, hex. The unique index is on THIS and not on the token,
  -- for the same reason 0190 hashes the endpoint: a btree entry has a hard
  -- 2704-byte ceiling and the length of somebody else's opaque string is not
  -- ours to bound.
  token_hash     text NOT NULL,

  -- THE APP'S OWN IDENTITY FOR THIS INSTALL — a random value the app generates
  -- once and keeps in its own storage. It is not a device identifier and cannot
  -- be correlated with anything outside this council's database; its only job is
  -- TOKEN ROTATION. Both Apple and Google reissue a token — after a restore, an
  -- app update, or on their own schedule — and without this the old row lives on,
  -- every send pays for a token that will never deliver, and the resident's
  -- device list grows a phantom entry per rotation. With it, a re-registration
  -- from the same install REPLACES the previous token instead of adding one.
  installation_id text,

  -- WHAT KIND OF DEVICE THIS IS, from a small fixed vocabulary that the web
  -- subscription table also uses. It is the whole basis of de-duplication (see
  -- the view below), so it is a CHECK-constrained column and not free text.
  -- It is coarse on purpose: it is enough to tell a phone from the tablet from
  -- the laptop, which is the only question it has to answer, and it is not a
  -- fingerprint.
  device_class   text NOT NULL DEFAULT 'other'
                 CHECK (device_class IN ('iphone', 'ipad', 'android-phone', 'android-tablet', 'mac', 'windows', 'other')),
  -- What the resident calls it, for their own device list. Never a user-agent.
  device_label   text,
  -- The bundle identifier / package name the token was issued for. A token is
  -- only valid for the app it came from, so a token registered by a build of a
  -- DIFFERENT app is a misconfiguration worth naming rather than a bad token.
  bundle_id      text,
  -- iOS only: which APNs token namespace this token belongs to. A TestFlight or
  -- development build produces a SANDBOX token, and sending it to the production
  -- host fails as `BadDeviceToken`. Recorded per device so a council that is
  -- piloting can hold both at once.
  environment    text CHECK (environment IN ('sandbox', 'production')),
  app_version    text,

  created_at     timestamptz NOT NULL DEFAULT now(),
  -- Touched on every app launch, which is how a silently-uninstalled app is
  -- eventually pruned. Neither Apple nor Google tells you about an uninstall
  -- until you send to it, and some never say anything at all.
  last_seen_at   timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz,
  last_error     text,
  failure_count  int NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_push_device_token
  ON platform.push_device (token_hash);
-- One row per install, so a rotated token updates rather than accumulates.
-- Partial, because `installation_id` is optional: a build that does not send one
-- still registers, it just loses the rotation cleanup.
CREATE UNIQUE INDEX IF NOT EXISTS uq_push_device_installation
  ON platform.push_device (customer_id, installation_id) WHERE installation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_push_device_customer ON platform.push_device (customer_id);
CREATE INDEX IF NOT EXISTS idx_push_device_last_seen ON platform.push_device (last_seen_at);

-- -----------------------------------------------------------------------------
-- The same vocabulary, on the web subscriptions that already exist.
-- -----------------------------------------------------------------------------
-- Nullable, and backfilled from the label the app already sends, because every
-- existing subscription was made before this column existed and a NULL here must
-- never cause a resident to stop being reached. NULL reads as 'other', and
-- 'other' never suppresses anything (see the view).
ALTER TABLE platform.push_subscription ADD COLUMN IF NOT EXISTS device_class text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'push_subscription_device_class_chk') THEN
    ALTER TABLE platform.push_subscription
      ADD CONSTRAINT push_subscription_device_class_chk
      CHECK (device_class IS NULL OR device_class IN ('iphone', 'ipad', 'android-phone', 'android-tablet', 'mac', 'windows', 'other'));
  END IF;
END $$;
-- The labels are the six `deviceLabel()` in apps/mobile/src/util/push.ts produces.
UPDATE platform.push_subscription SET device_class =
  CASE device_label
    WHEN 'iPhone'         THEN 'iphone'
    WHEN 'iPad'           THEN 'ipad'
    WHEN 'Android phone'  THEN 'android-phone'
    WHEN 'Android tablet' THEN 'android-tablet'
    WHEN 'Mac'            THEN 'mac'
    WHEN 'Windows PC'     THEN 'windows'
    ELSE 'other'
  END
 WHERE device_class IS NULL;

-- =============================================================================
-- THE DE-DUPLICATION RULE — written once, here, and nowhere else.
-- =============================================================================
-- The problem, stated exactly: a resident may have installed the council's app
-- from the App Store AND added the PWA to the same phone's home screen. Both
-- registrations are real, both work, and neither knows about the other — an
-- iOS app and a Safari page share no storage and no identity, so there is NO
-- signal that says "these two are the same handset". Anybody claiming otherwise
-- is guessing.
--
-- So this does not guess at a handset. It states a POLICY, and the policy is:
--
--     For one resident, at most one push per DEVICE CLASS, and where a native
--     registration exists for that class, the native one wins.
--
-- Native wins because it is strictly the better channel on the device that has
-- it: it is the one that works on iOS without the home-screen ritual, it is the
-- one the council paid Apple for, and it is the one that reports a dead
-- installation back so the table stays clean.
--
-- WHAT THIS GETS RIGHT. The common case, and the only one that produces a
-- visible defect: one person, one phone, both installs. They get one
-- notification.
--
-- WHAT IT COSTS, said plainly rather than buried. A resident with TWO devices of
-- the same class — two iPhones, the app on one and the PWA on the other — is
-- reached only on the one with the app. That is a real loss and it is the
-- deliberate trade: a notice that arrives on one of somebody's two phones is a
-- far smaller harm than one that arrives twice on the phone they are holding,
-- and the in-app copy is in their inbox on both regardless. An iPhone and an
-- iPad are DIFFERENT classes and both are reached, which is why the vocabulary
-- distinguishes them rather than collapsing to 'ios'.
--
-- WHY 'other' NEVER SUPPRESSES. 'other' is the bucket for "we could not tell".
-- Letting an unknown native device suppress an unknown web subscription would
-- mean a client that failed to classify itself silences a channel that works.
-- An unknown never wins an argument it cannot describe.
--
-- WHY THE CREDENTIAL JOIN IS INSIDE THE RULE. A native device whose transport
-- has no credential configured CANNOT BE SENT TO. If such a row were allowed to
-- suppress a web subscription, a council that registered devices before pasting
-- their Apple key would go completely silent — the worst possible failure, and
-- an invisible one. The join means an unusable native registration is not a
-- target and cannot suppress anything.
DROP VIEW IF EXISTS platform.v_push_target;
CREATE VIEW platform.v_push_target AS
  SELECT pd.customer_id,
         pd.transport,
         pd.id            AS device_id,
         NULL::uuid       AS subscription_id,
         pd.token,
         NULL::text       AS endpoint,
         NULL::text       AS p256dh,
         NULL::text       AS auth,
         pd.device_class,
         pd.device_label,
         COALESCE(pd.environment, pc.apns_environment, 'production') AS environment,
         pd.bundle_id
    FROM platform.push_device pd
    JOIN platform.push_credential pc
      ON pc.transport = pd.transport
     AND pc.is_active
     AND pc.credential IS NOT NULL
   UNION ALL
  SELECT ps.customer_id,
         'web'::text      AS transport,
         NULL::uuid       AS device_id,
         ps.id            AS subscription_id,
         NULL::text       AS token,
         ps.endpoint,
         ps.p256dh,
         ps.auth,
         COALESCE(ps.device_class, 'other') AS device_class,
         ps.device_label,
         NULL::text       AS environment,
         NULL::text       AS bundle_id
    FROM platform.push_subscription ps
   WHERE (ps.expires_at IS NULL OR ps.expires_at > now())
     AND NOT EXISTS (
           SELECT 1
             FROM platform.push_device pd
             JOIN platform.push_credential pc
               ON pc.transport = pd.transport
              AND pc.is_active
              AND pc.credential IS NOT NULL
            WHERE pd.customer_id  = ps.customer_id
              AND pd.device_class = COALESCE(ps.device_class, 'other')
              AND pd.device_class <> 'other');

COMMENT ON VIEW platform.v_push_target IS
  'Every device the council may push ONE copy of a notice to, per resident. The de-duplication rule between the store app and the PWA lives here and only here — see 0211_native_push.sql. Both the sender and the delivery-row device count read it.';
COMMENT ON TABLE platform.push_device IS
  'Native (APNs/FCM) device tokens. A token is a bearer capability: never returned by any API, never shown to staff, never logged.';
COMMENT ON TABLE platform.push_credential IS
  'Per-council Apple and Google push credentials. The private key in "credential" is sealed by the secret vault and must never be returned to a browser.';
