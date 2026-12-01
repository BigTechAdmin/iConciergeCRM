-- =============================================================================
-- 0184_notification_channels.sql — in-app, email and SMS, chosen by the resident.
--
-- The model so far answered "do I want to hear about this?". This adds "and how
-- would you like to be told?", which is a genuinely separate question: somebody
-- may well want every service update, but only wants their phone to buzz for the
-- ones that matter today.
--
-- The layering, and why:
--
--   * **In-app is always delivered.** It is not a channel the resident opts out
--     of, because it IS the record — the inbox is where "what was I told?" is
--     answered, and the council's proof of what it sent. Turning the CATEGORY
--     off is how a resident stops receiving something; that already works and
--     stops everything, in-app included.
--   * **Email and SMS are additional, and opt-in per category.** Per topic would
--     be over-fine — nobody wants to decide about texting separately for road
--     closures and library events — and one global switch would be too blunt,
--     since "text me about my own requests, email me the newsletter" is exactly
--     what people want. Category is the level at which the choice is meaningful.
--   * **A resident can set an account-wide default per channel** (category_id
--     NULL) and override it per category. Resolution is: their category choice,
--     then their account choice, then the category's shipped default.
--
-- Delivery becomes per channel, so one message to one person can be an in-app
-- row that arrived, an email that sent and an SMS that failed — and each is
-- recorded on its own, because "we told them" and "the text bounced" are
-- different facts and a council needs both.
--
-- Idempotent and council-agnostic.
-- =============================================================================

-- --- What a category ships with ----------------------------------------------
-- An array rather than three booleans: the set of channels is the unit that gets
-- read, resolved and compared, and a council adding a channel later (a push
-- token, say) should not need a schema change on every table that mentions one.
ALTER TABLE property.notification_category
  ADD COLUMN IF NOT EXISTS default_channels text[] NOT NULL DEFAULT ARRAY['inapp']::text[];

ALTER TABLE property.notification_category DROP CONSTRAINT IF EXISTS notification_category_channels_chk;
ALTER TABLE property.notification_category
  ADD CONSTRAINT notification_category_channels_chk
  -- inapp is mandatory and is not listed as opt-out-able: see the note above.
  CHECK (default_channels <@ ARRAY['inapp','email','sms']::text[]);

-- --- Which channels a particular notice should go out on ----------------------
-- NULL means "whatever the category says", which is what staff want almost
-- always. A message overrides it when the notice itself is the exception — an
-- emergency alert that should text people even though the category normally
-- only emails.
ALTER TABLE property.notification_message
  ADD COLUMN IF NOT EXISTS channels text[];
ALTER TABLE property.notification_message DROP CONSTRAINT IF EXISTS notification_message_channels_chk;
ALTER TABLE property.notification_message
  ADD CONSTRAINT notification_message_channels_chk
  CHECK (channels IS NULL OR channels <@ ARRAY['inapp','email','sms']::text[]);

-- --- What the resident chose --------------------------------------------------
-- Separate from notification_preference deliberately. That table answers "do I
-- want this?"; this one answers "how?". Folding them together would need a
-- nullable channel column with two different meanings for NULL, which is the
-- kind of cleverness that is misread six months later.
CREATE TABLE IF NOT EXISTS property.notification_channel_preference (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  -- NULL = the resident's account-wide default for this channel.
  category_id  uuid REFERENCES property.notification_category(id) ON DELETE CASCADE,
  channel      text NOT NULL,
  enabled      boolean NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_channel_pref_chk CHECK (channel IN ('email','sms'))
);
-- Two partial unique indexes, not one constraint: a NULL in a composite UNIQUE
-- does not collide with itself in PostgreSQL, so the same resident could
-- otherwise accumulate several contradictory account-wide rows for one channel.
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_channel_pref_account
  ON property.notification_channel_preference (customer_id, channel) WHERE category_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_channel_pref_category
  ON property.notification_channel_preference (customer_id, category_id, channel) WHERE category_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notification_channel_pref_customer
  ON property.notification_channel_preference (customer_id);

-- --- Delivery, per channel ----------------------------------------------------
ALTER TABLE property.notification_delivery
  ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'inapp',
  -- 'delivered' is the terminal state for in-app (it is in their inbox the
  -- moment the row exists). Email and SMS start 'queued' and are moved by the
  -- job that actually sends them, so a failure is visible rather than assumed.
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'delivered',
  ADD COLUMN IF NOT EXISTS sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS error text,
  -- Where it went, captured at send time. An address that changes later must not
  -- rewrite the record of where the message was actually sent.
  ADD COLUMN IF NOT EXISTS sent_to text;

ALTER TABLE property.notification_delivery DROP CONSTRAINT IF EXISTS notification_delivery_channel_chk;
ALTER TABLE property.notification_delivery
  ADD CONSTRAINT notification_delivery_channel_chk CHECK (channel IN ('inapp','email','sms'));
ALTER TABLE property.notification_delivery DROP CONSTRAINT IF EXISTS notification_delivery_status_chk;
ALTER TABLE property.notification_delivery
  ADD CONSTRAINT notification_delivery_status_chk CHECK (status IN ('queued','delivered','failed','skipped'));

-- One row per person PER CHANNEL now. The old index has to go first: a resident
-- legitimately has an in-app row and an email row for the same message.
DROP INDEX IF EXISTS property.uq_notification_delivery;
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_delivery_channel
  ON property.notification_delivery (message_id, customer_id, channel);

-- The inbox and the unread badge read in-app rows only — an emailed copy is not
-- a second thing in the inbox. Both indexes narrow to that.
DROP INDEX IF EXISTS property.idx_notification_delivery_inbox;
DROP INDEX IF EXISTS property.idx_notification_delivery_unread;
CREATE INDEX IF NOT EXISTS idx_notification_delivery_inbox
  ON property.notification_delivery (customer_id, created_at DESC)
  WHERE dismissed_at IS NULL AND channel = 'inapp';
CREATE INDEX IF NOT EXISTS idx_notification_delivery_unread
  ON property.notification_delivery (customer_id)
  WHERE read_at IS NULL AND dismissed_at IS NULL AND channel = 'inapp';
-- The queue the sending job drains.
CREATE INDEX IF NOT EXISTS idx_notification_delivery_pending
  ON property.notification_delivery (message_id, channel) WHERE status = 'queued';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_notification_channel_preference_ts') THEN
    CREATE TRIGGER trg_notification_channel_preference_ts BEFORE INSERT OR UPDATE
      ON property.notification_channel_preference FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
END $$;

-- --- Sensible shipped defaults for the categories that already exist ----------
-- Service updates go to email as well as the app: they are about the resident's
-- own business with the council and are the ones people most want in writing.
-- Broadcast categories stay in-app only until a council decides otherwise —
-- emailing every resident every road closure by default is how an app gets
-- uninstalled. Nothing defaults to SMS: a text costs money and is the most
-- intrusive channel, so a council opts into it deliberately.
UPDATE property.notification_category
   SET default_channels = ARRAY['inapp','email']::text[]
 WHERE code = 'service_updates' AND default_channels = ARRAY['inapp']::text[];
