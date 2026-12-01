-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0075_community_events_demo.sql — sample events for the Community Engagement
-- events calendar. Dates are anchored to the install date (current_date + N) so
-- the calendar always shows upcoming events, whenever the demo is set up.
-- Idempotent: each event is inserted only if one with the same title doesn't
-- already exist; each reminder only if its event has none yet.
-- =============================================================================

INSERT INTO property.community_event (title, category, start_at, end_at, all_day, location, description, audience, status)
SELECT v.title, v.category, v.start_at, v.end_at, v.all_day, v.location, v.description, v.audience::jsonb, v.status
FROM (VALUES
  ('Grants Information Evening', 'briefing',
     (current_date + 10)::timestamp + time '18:00', (current_date + 10)::timestamp + time '19:30', false,
     'Council Chambers, 536 New South Head Rd',
     'An information session on the upcoming Community Grants Program round — eligibility, how to apply, and Q&A with the grants team.',
     '{"segmentCodes":["CHARITIES","YOUTH_FORUM"]}', 'published'),
  ('Neighbourhood Consultation Drop-in', 'consultation',
     (current_date + 5)::timestamp + time '10:00', (current_date + 5)::timestamp + time '13:00', false,
     'Double Bay Library',
     'Drop in to share your views on the draft neighbourhood plan. No booking needed.',
     '{}', 'published'),
  ('Public Art Panel Meeting', 'meeting',
     (current_date + 14)::timestamp + time '17:30', (current_date + 14)::timestamp + time '19:00', false,
     'Committee Room 2',
     'Monthly meeting of the Public Art Panel.',
     '{"segmentCodes":["PUBLIC_ART","ARTS_CULTURE"]}', 'planned'),
  ('Twilight Makers Market', 'market',
     (current_date + 12)::timestamp + time '00:00', NULL, true,
     'Guilfoyle Park',
     'A community market of local makers, food stalls and live music.',
     '{}', 'published'),
  ('Youth Services Forum', 'workshop',
     (current_date + 21)::timestamp + time '16:00', (current_date + 21)::timestamp + time '18:00', false,
     'Council Youth Centre',
     'Quarterly forum for youth service providers and young people.',
     '{"segmentCodes":["YOUTH_FORUM"]}', 'planned'),
  ('Community Volunteer Celebration', 'celebration',
     (current_date + 28)::timestamp + time '18:30', (current_date + 28)::timestamp + time '21:00', false,
     'Council Chambers',
     'An evening to thank the volunteers who power our community programs.',
     '{"segmentCodes":["CHARITIES"]}', 'planned')
) AS v(title, category, start_at, end_at, all_day, location, description, audience, status)
WHERE NOT EXISTS (SELECT 1 FROM property.community_event e WHERE e.title = v.title);

-- A couple of scheduled reminders on the seeded events (audience left empty so
-- they inherit each event's own community group). Only added if the event has no
-- reminders yet.
INSERT INTO property.community_reminder (title, kind, due_date, lead_days, channel, audience, notes, is_active, event_id)
SELECT 'Reminder — ' || e.title, 'event', e.start_at::date, v.lead_days, 'email', '{}'::jsonb, v.notes, true, e.id
FROM (VALUES
  ('Grants Information Evening', 7, 'Please RSVP so we can cater. Bring any questions about your project.'),
  ('Grants Information Evening', 1, 'See you this evening — doors open 15 minutes early.'),
  ('Neighbourhood Consultation Drop-in', 2, 'Drop in any time between 10am and 1pm — no booking needed.'),
  ('Public Art Panel Meeting', 3, 'Agenda and papers are attached in the members'' area.')
) AS v(event_title, lead_days, notes)
JOIN property.community_event e ON e.title = v.event_title
WHERE NOT EXISTS (SELECT 1 FROM property.community_reminder r WHERE r.event_id = e.id AND r.lead_days = v.lead_days);
-- @demo-end
