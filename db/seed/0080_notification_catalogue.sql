-- =============================================================================
-- 0080_notification_catalogue.sql — the notification categories and topics a
-- council starts with, matching the three the reference product ships.
--
-- These are DEFAULTS, not fixtures: a council renames them, adds topics and
-- switches them off in Administration → Notifications. Only the first category
-- is marked `is_system`, because the software raises those messages itself when
-- something happens to a resident's own record — it looks the category up by
-- code, so it must always exist.
--
-- `default_enabled` is set the way a resident would reasonably expect on the day
-- they install the app: updates about their OWN requests on (they asked for
-- those by lodging the request), council-wide broadcasts on but narrow, and
-- nothing that would feel like marketing. A council can change any of it.
--
-- Idempotent: ON CONFLICT DO NOTHING on the code, so re-seeding never disturbs
-- a council's own edits.
-- =============================================================================

-- default_channels is set HERE, not in migration 0184, because migrations run
-- BEFORE seeds: 0184's UPDATE ran against a table that had no categories in it
-- yet, so on every fresh install the defaults silently stayed in-app only. (The
-- same trap seed 0076 exists for.) 0184 keeps its UPDATE for databases that
-- already had the catalogue.
--
-- Service updates go to email as well as the app: they are about the resident's
-- own business with the council and are the ones people most want in writing.
-- Broadcast categories stay in-app only until a council decides otherwise —
-- emailing every resident every road closure by default is how an app gets
-- uninstalled. Nothing defaults to SMS: a text costs money and is the most
-- intrusive channel, so a council opts into it deliberately.
INSERT INTO property.notification_category (code, name, description, icon, tone, sort_order, default_enabled, is_system, default_channels) VALUES
  ('service_updates', 'My Service updates', 'Status changes on your requests and bookings', 'checkmark-circle', 'green',  10, true,  true,  ARRAY['inapp','email']::text[]),
  ('events_alerts',   'Events & alerts',    'Local events and community alerts',            'calendar',         'orange', 20, true,  false, ARRAY['inapp']::text[]),
  ('general',         'General Notifications', 'Council-wide updates',                      'information-circle','blue',  30, true,  false, ARRAY['inapp']::text[])
ON CONFLICT (code) DO NOTHING;

-- --- Topics -------------------------------------------------------------------
-- Inserted by looking the category up by code so this seed is safe on a database
-- where the categories already exist with council-chosen names.
INSERT INTO property.notification_topic (category_id, code, name, sort_order, default_enabled)
SELECT c.id, t.code, t.name, t.sort_order, t.default_enabled
  FROM property.notification_category c
  JOIN (VALUES
    -- My Service updates — the things that happened to YOU. All on by default:
    -- lodging a request is itself a request to be told what happens to it.
    ('service_updates', 'service_requests', 'Service requests',  10, true),
    ('service_updates', 'waste_collections','Waste collections', 20, true),
    ('service_updates', 'venue_bookings',   'Venue bookings',    30, true),
    ('service_updates', 'appointments',     'Appointments',      40, true),
    ('service_updates', 'rates',            'Rates and payments',50, true),
    -- Events & alerts — genuinely local, genuinely useful. Community alerts
    -- default on because they carry the emergency notices.
    ('events_alerts',   'council_events',   'Council events',    10, true),
    ('events_alerts',   'library_events',   'Library events',    20, true),
    ('events_alerts',   'road_closures',    'Road closures',     30, true),
    ('events_alerts',   'community_alerts', 'Community alerts',  40, true),
    -- General — the council-wide practicalities.
    ('general',         'bin_collection',   'Bin Collection Days', 10, true),
    ('general',         'office_hours',     'Office Hours',        20, true),
    ('general',         'office_closures',  'Office Closures',     30, true),
    ('general',         'announcements',    'General Announcements',40, true)
  ) AS t(category_code, code, name, sort_order, default_enabled)
    ON t.category_code = c.code
ON CONFLICT (category_id, code) DO NOTHING;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- --- A couple of demo notices -------------------------------------------------
-- Without these the resident's inbox is empty on a fresh install and nobody can
-- see that the screen works at all — the same reason the iWasteless noticeboard
-- had no photo for months. Created as SENT so the fan-out below can deliver them
-- to whoever the demo signs in as.
INSERT INTO property.notification_message (message_number, category_id, topic_id, title, body, audience, source, status, sent_at)
SELECT 'NOT-00001', c.id, t.id,
       'Christmas bin collection days',
       'Collections on Christmas Day and New Year''s Day move to the following Saturday. All other collections run as normal. Please have your bin out by 6am.',
       'subscribers', 'staff', 'sent', now() - interval '2 days'
  FROM property.notification_category c
  LEFT JOIN property.notification_topic t ON t.category_id = c.id AND t.code = 'bin_collection'
 WHERE c.code = 'general'
   AND NOT EXISTS (SELECT 1 FROM property.notification_message WHERE message_number = 'NOT-00001');

INSERT INTO property.notification_message (message_number, category_id, topic_id, title, body, audience, source, status, sent_at)
SELECT 'NOT-00002', c.id, t.id,
       'Poplar Avenue closed for resurfacing',
       'Poplar Avenue will be closed between Bridge Street and the roundabout from 7am to 4pm on Thursday while the surface is renewed. Local access will be maintained for residents.',
       'subscribers', 'staff', 'sent', now() - interval '6 hours'
  FROM property.notification_category c
  LEFT JOIN property.notification_topic t ON t.category_id = c.id AND t.code = 'road_closures'
 WHERE c.code = 'events_alerts'
   AND NOT EXISTS (SELECT 1 FROM property.notification_message WHERE message_number = 'NOT-00002');

-- Deliver the demo notices to every customer who has an app account, so whoever
-- the demo signs in as has something in their inbox. Subject to the same
-- preference rules the real fan-out uses: absent preference = the default.
--
-- The delivery is written as an explicit 'inapp' row and the conflict is taken on
-- (message_id, customer_id, channel). Migration 0184 made a delivery one row PER
-- CHANNEL — a resident legitimately has an in-app row and an email row for the same
-- message — and dropped the old (message_id, customer_id) unique index in favour of
-- one that includes the channel. This seed still named the old index as its conflict
-- target, so from 0184 onwards it failed outright with "there is no unique or
-- exclusion constraint matching the ON CONFLICT specification", taking every seeded
-- database (and therefore every self-test) down with it.
INSERT INTO property.notification_delivery (message_id, customer_id, channel, created_at)
SELECT m.id, pa.customer_id, 'inapp', m.sent_at
  FROM property.notification_message m
  JOIN property.notification_category c ON c.id = m.category_id
  JOIN property.portal_account pa ON pa.customer_id IS NOT NULL
 WHERE m.message_number IN ('NOT-00001','NOT-00002')
   AND COALESCE((SELECT p.enabled FROM property.notification_preference p
                  WHERE p.customer_id = pa.customer_id AND p.category_id = c.id AND p.topic_id IS NULL),
                c.default_enabled)
ON CONFLICT (message_id, customer_id, channel) DO NOTHING;

UPDATE property.notification_message m
   SET sent_count = (SELECT count(*) FROM property.notification_delivery d WHERE d.message_id = m.id)
 WHERE m.message_number IN ('NOT-00001','NOT-00002');

-- Advance the reference sequence past the demo notices so the first notification
-- staff compose does not collide with them. (Migrations run BEFORE seeds, so the
-- sequence was set from an empty table; this is the same trap seed 0076 exists
-- for.)
SELECT setval('meta.seq_notification',
              GREATEST((SELECT last_value FROM meta.seq_notification),
                       COALESCE((SELECT max((regexp_replace(message_number, '^NOT-', ''))::bigint)
                                   FROM property.notification_message
                                  WHERE message_number ~ '^NOT-[0-9]+$'), 0),
                       1));

-- @demo-end
