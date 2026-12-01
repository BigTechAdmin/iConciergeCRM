-- =============================================================================
-- 0183_notifications.sql — council notifications, both sides.
--
-- Two different things are called "notifications" and they need one model:
--
--   1. **Things that happened to you.** Your service request moved to Under
--      Investigation; your waste collection is booked for Thursday; your venue
--      booking was approved. These are raised by the system, addressed to one
--      resident, and are the reason most people open a council app twice.
--   2. **Things the council is telling everyone.** Bin collection days over the
--      Christmas period, the library's opening hours, a road closure. These are
--      composed by staff and go to whoever has asked to hear about them.
--
-- Both are a MESSAGE plus a DELIVERY to a person. Keeping them in one model is
-- what lets the resident have a single inbox with one unread count, and lets
-- staff see who actually received what.
--
-- The consent model is the part worth being careful about. A council that sends
-- people things they did not ask for gets its notifications switched off
-- entirely, so subscription is explicit and layered:
--
--   * a CATEGORY is a switch ("Events & alerts"), and
--   * a TOPIC is a finer choice inside it ("Road closures").
--
-- A message reaches a resident only when the category is on AND, if the message
-- names a topic, that topic is on. Preferences are stored only where a resident
-- has DECIDED something: an absent row means "the default for that category or
-- topic", so a council adding a new topic later does not silently subscribe
-- everybody, nor silently exclude them — the default it ships with decides, and
-- that default is visible in the staff admin.
--
-- Idempotent and council-agnostic, like every migration here.
-- =============================================================================

-- --- Categories: the switches a resident sees --------------------------------
CREATE TABLE IF NOT EXISTS property.notification_category (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL,
  name            text NOT NULL,
  description     text,
  icon            text,                                  -- Ionicons name, for the app
  tone            text NOT NULL DEFAULT 'teal',          -- card accent colour key
  sort_order      int  NOT NULL DEFAULT 100,
  default_enabled boolean NOT NULL DEFAULT true,         -- what a new resident gets
  -- A system category is raised BY the software (service updates), so staff may
  -- rename it but must not delete it — the code that raises those messages looks
  -- it up by code and would have nowhere to put them.
  is_system       boolean NOT NULL DEFAULT false,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_category_code ON property.notification_category (code);

-- --- Topics: the finer choices inside a category -----------------------------
CREATE TABLE IF NOT EXISTS property.notification_topic (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id     uuid NOT NULL REFERENCES property.notification_category(id) ON DELETE CASCADE,
  code            text NOT NULL,
  name            text NOT NULL,
  description     text,
  sort_order      int  NOT NULL DEFAULT 100,
  default_enabled boolean NOT NULL DEFAULT true,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_topic_code ON property.notification_topic (category_id, code);
CREATE INDEX IF NOT EXISTS idx_notification_topic_category ON property.notification_topic (category_id);

-- --- What a resident has decided ---------------------------------------------
-- One row per DECISION, not per possible choice. `topic_id IS NULL` means the
-- row is about the whole category. Two partial unique indexes rather than one
-- constraint, because a NULL in a composite UNIQUE does not collide with itself
-- in PostgreSQL — the same resident could otherwise end up with several
-- contradictory category-level rows.
CREATE TABLE IF NOT EXISTS property.notification_preference (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  category_id  uuid NOT NULL REFERENCES property.notification_category(id) ON DELETE CASCADE,
  topic_id     uuid REFERENCES property.notification_topic(id) ON DELETE CASCADE,
  enabled      boolean NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_pref_category
  ON property.notification_preference (customer_id, category_id) WHERE topic_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_pref_topic
  ON property.notification_preference (customer_id, topic_id) WHERE topic_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notification_pref_customer ON property.notification_preference (customer_id);

-- --- The message itself -------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.notification_message (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_number text,
  category_id    uuid NOT NULL REFERENCES property.notification_category(id) ON DELETE RESTRICT,
  topic_id       uuid REFERENCES property.notification_topic(id) ON DELETE SET NULL,
  title          text NOT NULL,
  body           text,
  -- Where tapping it should take the resident. Kept as a screen name + params
  -- rather than a URL: the app is not a website, and a dead link in a
  -- notification is worse than no link.
  link_screen    text,
  link_params    jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 'subscribers' — everyone who has asked to hear about this category/topic.
  -- 'all'         — every resident with an app account, subject to the category
  --                 switch. For genuine council-wide notices only.
  -- 'customer'    — one named resident: a service update about their own request.
  audience       text NOT NULL DEFAULT 'subscribers',
  customer_id    uuid REFERENCES property.customer(id) ON DELETE CASCADE,
  -- Where the message came from. A system message is raised by the software when
  -- something happened to a resident's own record; a staff one was composed.
  source         text NOT NULL DEFAULT 'staff',
  -- What the message is ABOUT, so a service update can link back to its record
  -- and staff can see the trail both ways.
  module_code    text,
  source_record_id uuid,
  status         text NOT NULL DEFAULT 'draft',   -- draft | sent | cancelled
  scheduled_for  timestamptz,
  sent_at        timestamptz,
  sent_count     int NOT NULL DEFAULT 0,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_message_audience_chk CHECK (audience IN ('subscribers','all','customer')),
  CONSTRAINT notification_message_status_chk   CHECK (status IN ('draft','sent','cancelled')),
  CONSTRAINT notification_message_source_chk   CHECK (source IN ('staff','system')),
  -- An audience of one has to name the one.
  CONSTRAINT notification_message_customer_chk CHECK (audience <> 'customer' OR customer_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_notification_message_status ON property.notification_message (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notification_message_category ON property.notification_message (category_id);
CREATE INDEX IF NOT EXISTS idx_notification_message_record ON property.notification_message (module_code, source_record_id);

-- --- Who actually received it -------------------------------------------------
-- The delivery, not the message, is what the resident's inbox and unread count
-- read. Fanning out at SEND time (rather than working out the audience at read
-- time) means a resident who unsubscribes later still keeps what they were
-- already sent, and staff can report on who received what — both of which a
-- "compute the audience when they look" design gets wrong.
CREATE TABLE IF NOT EXISTS property.notification_delivery (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id   uuid NOT NULL REFERENCES property.notification_message(id) ON DELETE CASCADE,
  customer_id  uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  read_at      timestamptz,
  -- Clearing a notification from your inbox hides it from YOU. It does not
  -- delete it, because the delivery is also the council's record that you were
  -- told — and "who did we tell?" is the first question asked about any notice
  -- that turns out to have been wrong. A resident tidying their inbox must not
  -- be able to erase that; the two things merely look the same from the app.
  dismissed_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_delivery ON property.notification_delivery (message_id, customer_id);
-- The two reads the app does on every launch: my inbox, and my unread count.
-- Both exclude dismissed rows, so both indexes do too.
CREATE INDEX IF NOT EXISTS idx_notification_delivery_inbox
  ON property.notification_delivery (customer_id, created_at DESC) WHERE dismissed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_notification_delivery_unread
  ON property.notification_delivery (customer_id) WHERE read_at IS NULL AND dismissed_at IS NULL;

-- --- Timestamps + audit -------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification_category','notification_topic','notification_preference','notification_message'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_' || t || '_ts') THEN
      EXECUTE format('CREATE TRIGGER trg_%s_ts BEFORE INSERT OR UPDATE ON property.%I FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t, t);
    END IF;
  END LOOP;
  -- Deliveries are high-volume and append-only; auditing every one would double
  -- the write cost of a broadcast for no investigative value. The MESSAGE is
  -- audited, which is the thing a council would ever be asked about.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_audit_notification_message') THEN
    CREATE TRIGGER trg_audit_notification_message AFTER INSERT OR UPDATE OR DELETE
      ON property.notification_message FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_audit_notification_category') THEN
    CREATE TRIGGER trg_audit_notification_category AFTER INSERT OR UPDATE OR DELETE
      ON property.notification_category FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
END $$;

-- --- Role grants --------------------------------------------------------------
-- Sending is separated from composing on purpose. Writing a notice and
-- broadcasting it to every resident in the council are different acts with very
-- different consequences, and there is no un-send; plenty of councils will want
-- the second to sit with fewer people than the first. Customer-service staff can
-- compose and read; only a communications role sends and administers.
UPDATE platform.app_role SET permissions = permissions || ARRAY['notifications.view','notifications.edit']
  WHERE code IN ('records_officer','customer_service') AND NOT ('notifications.view' = ANY(permissions)) AND NOT ('*' = ANY(permissions));
UPDATE platform.app_role SET permissions = array_append(permissions, 'notifications.view')
  WHERE code IN ('rates_officer','finance_officer','read_only') AND NOT ('notifications.view' = ANY(permissions)) AND NOT ('*' = ANY(permissions));

-- --- Reference numbering ------------------------------------------------------
-- A real PostgreSQL sequence via meta.next_ref, not count(*)+1 and not the
-- gap-free row-locked numbering: a notification reference is operational, a gap
-- in it is harmless, and a broadcast must not serialise every writer behind a
-- row lock. (See migration 0179 for why that distinction exists.)
CREATE SEQUENCE IF NOT EXISTS meta.seq_notification;
SELECT setval('meta.seq_notification',
              GREATEST((SELECT last_value FROM meta.seq_notification),
                       COALESCE((SELECT max((regexp_replace(message_number, '^NOT-', ''))::bigint)
                                   FROM property.notification_message
                                  WHERE message_number ~ '^NOT-[0-9]+$'), 0),
                       1));
