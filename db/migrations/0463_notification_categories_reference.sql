-- =============================================================================
-- 0463_notification_categories_reference.sql
--
-- THE THREE NOTIFICATION CATEGORIES, AS REFERENCE DATA AND NOT ONLY AS SEED.
--
-- A council reported (6 November) that its email account sent the test message
-- and nothing else. Whether a notice about a resident's own request or booking
-- is emailed is decided by its notification CATEGORY: the fan-out emails a
-- resident when the category includes email (or the resident asked for it).
-- The categories were created only by seed 0080, and a live server is migrated,
-- never seeded, so an installation that missed that seed had no category at
-- all and every notice stayed in the app.
--
-- This puts the same three categories and their topics in place on any
-- database that does not already have them. ON CONFLICT DO NOTHING on the
-- codes: a council's own names, switches and channels are never touched, and a
-- database that already has them is unchanged. Nothing is removed.
-- =============================================================================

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

-- Push is NOT added here, unlike seed 0084. A council that wants push for its
-- own updates switches it on under Notifications; and leaving the shipped value
-- at in-app and email keeps every earlier idempotent migration (0184's channel
-- check allows in-app, email and SMS) safe to run again over these rows.
