-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0088_community_event_demo.sql — attendees and RSVPs on the demo events.
--
-- The events calendar seeded by 0075 had nobody coming to anything, so every
-- attendee, invitation and RSVP screen opened empty on a fresh demo — which is
-- how a feature ends up looking broken to the person evaluating it. (The
-- iWasteless noticeboard had exactly this problem: there was no seed data at
-- all, which is why nobody noticed the photo had never worked.)
--
-- It seeds all three kinds of attendee so the difference is visible on screen:
-- community CONTACTS, a RESIDENT from the customer register, and an AD-HOC guest
-- typed in for this event alone. RSVP responses are spread across accepted,
-- declined and still-awaiting so the summary shows all three, plus somebody who
-- has not been invited at all — which is a different thing from somebody who has
-- ignored an invitation, and the screen has to be able to say so.
--
-- Idempotent: everything is guarded on "this event has no attendees yet".
-- =============================================================================

-- The grants evening is the one with a real invitation list, so it gets the
-- RSVP settings too.
UPDATE property.community_event
   SET capacity = 60, rsvp_required = true, rsvp_due_date = (start_at::date - 3)
 WHERE title = 'Grants Information Evening' AND capacity IS NULL;

-- --- Contacts from the community register ------------------------------------
-- Everyone who represents a charity, a resident group or an arts organisation.
INSERT INTO property.community_event_attendee
  (event_id, contact_id, organisation_id, role, invited_at, rsvp_status, rsvp_at, rsvp_source, rsvp_guests, rsvp_note)
SELECT e.id, c.id, c.organisation_id, 'attendee',
       now() - interval '6 days',
       v.status,
       CASE WHEN v.status IN ('accepted','declined','tentative') THEN now() - interval '4 days' END,
       CASE WHEN v.status IN ('accepted','declined','tentative') THEN v.source END,
       v.guests, v.note
  FROM property.community_event e
  JOIN (VALUES
    ('Ashby',      'accepted',  'link',  1, 'Bringing our treasurer.'),
    ('Diallo',     'accepted',  'link',  0, NULL),
    ('Nolan',      'declined',  'staff', 0, 'Phoned — away that week.'),
    ('Sullivan',   'invited',   NULL,    0, NULL),
    ('Whitfield',  'tentative', 'link',  0, 'Will confirm closer to the date.')
  ) AS v(surname, status, source, guests, note) ON true
  JOIN property.community_contact c ON c.surname = v.surname AND c.is_active
 WHERE e.title = 'Grants Information Evening'
   AND NOT EXISTS (SELECT 1 FROM property.community_event_attendee a WHERE a.event_id = e.id);

-- --- A resident from the customer register -----------------------------------
-- The second attendee kind: somebody the rest of the ERP already knows, whose
-- name, email and phone are read live from their customer record rather than
-- copied here.
INSERT INTO property.community_event_attendee
  (event_id, customer_id, role, invited_at, rsvp_status, rsvp_at, rsvp_source)
SELECT e.id, cu.id, 'attendee', now() - interval '6 days', 'accepted', now() - interval '3 days', 'link'
  FROM property.community_event e
  CROSS JOIN LATERAL (
    SELECT id FROM property.customer
     WHERE is_active AND erased_at IS NULL AND email IS NOT NULL
     ORDER BY created_at LIMIT 1
  ) cu
 WHERE e.title = 'Grants Information Evening'
   AND NOT EXISTS (SELECT 1 FROM property.community_event_attendee a
                    WHERE a.event_id = e.id AND a.customer_id IS NOT NULL);

-- --- An ad-hoc guest ---------------------------------------------------------
-- The third kind: a person with no record anywhere in the system, typed in for
-- this event only. This is the case that made a plain "pick from the register"
-- attendee list unusable — the guest speaker is never on the register.
INSERT INTO property.community_event_attendee
  (event_id, person_name, person_email, person_phone, person_organisation, role, invited_at, rsvp_status, rsvp_at, rsvp_source)
SELECT e.id, 'Dr Helena Marsh', 'helena.marsh@grantsadvisory.example', '0400 555 118',
       'NSW Grants Advisory Panel', 'speaker', now() - interval '6 days', 'accepted', now() - interval '5 days', 'staff'
  FROM property.community_event e
 WHERE e.title = 'Grants Information Evening'
   AND NOT EXISTS (SELECT 1 FROM property.community_event_attendee a
                    WHERE a.event_id = e.id AND a.person_name = 'Dr Helena Marsh');

-- --- A list nobody has been invited from yet ---------------------------------
-- The Youth Services Forum has a list being built and no invitations sent, so
-- the "not yet invited" state is visible somewhere in the demo.
INSERT INTO property.community_event_attendee (event_id, contact_id, organisation_id, role)
SELECT e.id, c.id, c.organisation_id, 'attendee'
  FROM property.community_event e
  JOIN property.community_contact c ON c.surname IN ('Rao','Okafor','Fitzgerald') AND c.is_active
 WHERE e.title = 'Youth Services Forum'
   AND NOT EXISTS (SELECT 1 FROM property.community_event_attendee a WHERE a.event_id = e.id);
-- @demo-end
