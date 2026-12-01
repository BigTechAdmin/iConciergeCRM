-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0061_engagement_consultations.sql — sample public consultations (generic).
--
-- Entirely fictitious, council-agnostic sample data so the Consultation Hub is
-- demonstrable end to end: a few projects across the engagement lifecycle, each
-- with content, key dates, a document/link library and a survey; a handful of
-- registered participants with demographics; some survey responses, a couple of
-- comments (one awaiting moderation), subscriptions and page views. No council
-- name or domain appears anywhere. Idempotent.
-- =============================================================================

-- --- Projects -----------------------------------------------------------------
INSERT INTO property.engagement_project
  (slug, title, summary, body, category, status, stage, project_manager_email, opens_at, closes_at, published_at,
   collect_demographics, intro_message, thanks_message, sort_order, page_views)
SELECT v.slug, v.title, v.summary, v.body, v.category, v.status, v.stage, v.pm, v.opens::date, v.closes::date,
       v.published, v.demo::jsonb, v.intro, v.thanks, v.so, v.views
FROM (VALUES
  ('draft-neighbourhood-greening', 'Neighbourhood Greening Strategy',
     'Help shape how we green our streets, parks and public spaces over the next decade.',
     '<p>We are developing a long-term strategy to increase canopy cover and green space across our neighbourhoods. Share your priorities and ideas.</p>',
     'Environment', 'published', 'Open for feedback', 'greening@council.example',
     (current_date - 10), (current_date + 20), (now() - interval '10 days'),
     '{"suburb":true,"age":true,"interests":true}', 'Thanks for taking part — your feedback shapes the draft strategy.',
     'Thank you for your submission. We will publish a summary of what we heard.', 10, 340),
  ('main-street-upgrade', 'Main Street Upgrade — Concept Designs',
     'Review three concept designs for the Main Street upgrade and tell us which you prefer.',
     '<p>We have prepared three concept designs for the Main Street upgrade. Review the plans in the document library and complete the short survey.</p>',
     'Transport', 'published', 'Open for feedback', 'mainstreet@council.example',
     (current_date - 5), (current_date + 30), (now() - interval '5 days'),
     '{"suburb":true,"age":true,"gender":true}', 'Have your say on the concept designs.',
     'Thanks — your preference has been recorded.', 20, 512),
  ('community-grants-review', 'Community Grants Program Review',
     'We are reviewing how community grants are allocated. Tell us what matters most.',
     '<p>Our community grants program is under review. This consultation seeks feedback from past applicants and community groups.</p>',
     'Community', 'draft', 'In preparation', 'grants@council.example',
     NULL, (current_date + 45), NULL,
     '{"suburb":true,"interests":true}', 'This consultation is in preparation.',
     'Thank you for your interest.', 30, 0),
  ('foreshore-masterplan', 'Foreshore Masterplan (Closed)',
     'Consultation on the foreshore masterplan is now closed. Thank you to everyone who took part.',
     '<p>This consultation is closed. A summary of feedback is available in the document library.</p>',
     'Planning', 'archived', 'Closed', 'foreshore@council.example',
     (current_date - 120), (current_date - 30), (now() - interval '120 days'),
     '{"suburb":true}', 'This consultation has closed.', 'Thank you for your submission.', 40, 1280)
) AS v(slug, title, summary, body, category, status, stage, pm, opens, closes, published, demo, intro, thanks, so, views)
WHERE NOT EXISTS (SELECT 1 FROM property.engagement_project p WHERE p.slug = v.slug);

UPDATE property.engagement_project SET archived_at = now() - interval '25 days'
 WHERE slug = 'foreshore-masterplan' AND archived_at IS NULL;

-- --- Key dates ----------------------------------------------------------------
INSERT INTO property.engagement_key_date (project_id, label, date, description, sort_order)
SELECT p.id, v.label, v.d::date, v.descr, v.so
FROM (VALUES
  ('draft-neighbourhood-greening', 'Consultation opens', (current_date - 10), 'Have your say opens', 10),
  ('draft-neighbourhood-greening', 'Community drop-in session', (current_date + 5), 'Meet the team at the town hall', 20),
  ('draft-neighbourhood-greening', 'Consultation closes', (current_date + 20), 'Final day for feedback', 30),
  ('main-street-upgrade', 'Concept designs published', (current_date - 5), NULL, 10),
  ('main-street-upgrade', 'Consultation closes', (current_date + 30), NULL, 20)
) AS v(slug, label, d, descr, so)
JOIN property.engagement_project p ON p.slug = v.slug
WHERE NOT EXISTS (SELECT 1 FROM property.engagement_key_date k WHERE k.project_id = p.id AND k.label = v.label);

-- --- Library items ------------------------------------------------------------
INSERT INTO property.engagement_library_item (project_id, kind, title, url, description, sort_order)
SELECT p.id, v.kind, v.title, v.url, v.descr, v.so
FROM (VALUES
  ('draft-neighbourhood-greening', 'document', 'Draft Greening Strategy (PDF)', 'https://example.org/greening-draft.pdf', 'The full draft strategy', 10),
  ('draft-neighbourhood-greening', 'link',     'Tree canopy interactive map',    'https://example.org/canopy-map', 'Explore current canopy cover', 20),
  ('main-street-upgrade', 'image',    'Concept A render', 'https://example.org/concept-a.jpg', 'Option A — widened footpaths', 10),
  ('main-street-upgrade', 'image',    'Concept B render', 'https://example.org/concept-b.jpg', 'Option B — separated cycleway', 20),
  ('main-street-upgrade', 'document', 'Concept designs pack (PDF)', 'https://example.org/main-street-concepts.pdf', 'All three concepts', 30),
  ('foreshore-masterplan', 'document', 'What we heard — summary report', 'https://example.org/foreshore-summary.pdf', 'Summary of feedback', 10)
) AS v(slug, kind, title, url, descr, so)
JOIN property.engagement_project p ON p.slug = v.slug
WHERE NOT EXISTS (SELECT 1 FROM property.engagement_library_item li WHERE li.project_id = p.id AND li.title = v.title);

-- --- Surveys + questions ------------------------------------------------------
INSERT INTO property.engagement_survey (project_id, name, intro_message, thanks_message, sort_order)
SELECT p.id, v.name, v.intro, v.thanks, v.so
FROM (VALUES
  ('draft-neighbourhood-greening', 'Greening priorities survey', 'A few quick questions about your greening priorities.', 'Thanks for your input!', 10),
  ('main-street-upgrade', 'Concept design preference', 'Tell us which concept you prefer and why.', 'Thanks — preference recorded.', 10)
) AS v(slug, name, intro, thanks, so)
JOIN property.engagement_project p ON p.slug = v.slug
WHERE NOT EXISTS (SELECT 1 FROM property.engagement_survey s WHERE s.project_id = p.id AND s.name = v.name);

INSERT INTO property.engagement_survey_question (survey_id, prompt, qtype, options, is_required, sort_order)
SELECT s.id, v.prompt, v.qtype, v.options::jsonb, v.req, v.so
FROM (VALUES
  ('Greening priorities survey', 'How important is increasing street tree canopy to you?', 'rating', NULL, true, 10),
  ('Greening priorities survey', 'Which green spaces do you use most?', 'multi', '["Parks","Street verges","Reserves","Community gardens"]', false, 20),
  ('Greening priorities survey', 'What would you most like to see improved?', 'textarea', NULL, false, 30),
  ('Concept design preference', 'Which concept do you prefer?', 'single', '["Concept A","Concept B","Concept C"]', true, 10),
  ('Concept design preference', 'Please tell us why', 'textarea', NULL, false, 20)
) AS v(survey_name, prompt, qtype, options, req, so)
JOIN property.engagement_survey s ON s.name = v.survey_name
WHERE NOT EXISTS (SELECT 1 FROM property.engagement_survey_question q WHERE q.survey_id = s.id AND q.prompt = v.prompt);

-- --- Participants (fictitious) ------------------------------------------------
INSERT INTO property.engagement_participant (username, email, full_name, suburb, postcode, gender, age_band, areas_of_interest, subscribed, source)
SELECT v.username, v.email, v.full_name, v.suburb, v.postcode, v.gender, v.age, v.interests, v.sub, 'Registration'
FROM (VALUES
  ('greenthumb42',  'p1@example.org', 'Alex Rivera',    'Northwood', '2100', 'female', '35-44', 'Environment, Parks', true),
  ('citycyclist',   'p2@example.org', 'Sam Lee',        'Eastvale',  '2101', 'male',   '25-34', 'Transport, Cycling', true),
  ('localmum',      'p3@example.org', 'Jordan Blake',   'Northwood', '2100', 'female', '35-44', 'Community, Childcare', true),
  ('quietwalker',   'p4@example.org', 'Pat Morgan',     'Southbank', '2102', 'other',  '55-64', 'Environment', false),
  ('newresident',   'p5@example.org', 'Chris Taylor',   'Eastvale',  '2101', 'male',   '18-24', 'Transport', true)
) AS v(username, email, full_name, suburb, postcode, gender, age, interests, sub)
WHERE NOT EXISTS (SELECT 1 FROM property.engagement_participant ep WHERE ep.email = v.email);

-- --- Subscriptions ------------------------------------------------------------
INSERT INTO property.engagement_subscription (project_id, participant_id)
SELECT p.id, ep.id
FROM (VALUES
  ('draft-neighbourhood-greening', 'p1@example.org'),
  ('draft-neighbourhood-greening', 'p3@example.org'),
  ('draft-neighbourhood-greening', 'p4@example.org'),
  ('main-street-upgrade', 'p2@example.org'),
  ('main-street-upgrade', 'p5@example.org')
) AS v(slug, email)
JOIN property.engagement_project p ON p.slug = v.slug
JOIN property.engagement_participant ep ON ep.email = v.email
ON CONFLICT DO NOTHING;

-- --- Survey responses ---------------------------------------------------------
-- Greening survey: two responses with demographics + answers.
DO $$
DECLARE sv uuid; pj uuid; q1 uuid; q2 uuid; q3 uuid; pa uuid; pb uuid; r uuid;
BEGIN
  SELECT s.id, s.project_id INTO sv, pj FROM property.engagement_survey s WHERE s.name='Greening priorities survey';
  IF sv IS NULL THEN RETURN; END IF;
  SELECT id INTO q1 FROM property.engagement_survey_question WHERE survey_id=sv AND qtype='rating';
  SELECT id INTO q2 FROM property.engagement_survey_question WHERE survey_id=sv AND qtype='multi';
  SELECT id INTO q3 FROM property.engagement_survey_question WHERE survey_id=sv AND qtype='textarea';
  SELECT id INTO pa FROM property.engagement_participant WHERE email='p1@example.org';
  SELECT id INTO pb FROM property.engagement_participant WHERE email='p3@example.org';

  IF NOT EXISTS (SELECT 1 FROM property.engagement_response WHERE survey_id=sv AND participant_id=pa) THEN
    INSERT INTO property.engagement_response (survey_id, project_id, participant_id, demographics, submitted_at)
      VALUES (sv, pj, pa, '{"suburb":"Northwood","age_band":"35-44","interests":"Environment, Parks"}', now() - interval '6 days') RETURNING id INTO r;
    INSERT INTO property.engagement_answer (response_id, question_id, value, values) VALUES
      (r, q1, '5', NULL),
      (r, q2, NULL, '["Parks","Street verges"]'),
      (r, q3, 'More shade trees along the main footpaths please.', NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM property.engagement_response WHERE survey_id=sv AND participant_id=pb) THEN
    INSERT INTO property.engagement_response (survey_id, project_id, participant_id, demographics, submitted_at)
      VALUES (sv, pj, pb, '{"suburb":"Northwood","age_band":"35-44","interests":"Community, Childcare"}', now() - interval '3 days') RETURNING id INTO r;
    INSERT INTO property.engagement_answer (response_id, question_id, value, values) VALUES
      (r, q1, '4', NULL),
      (r, q2, NULL, '["Community gardens","Parks"]'),
      (r, q3, 'Community gardens near the school would be wonderful.', NULL);
  END IF;
END $$;

-- --- Comments (one approved, one pending moderation) -------------------------
INSERT INTO property.engagement_comment (project_id, participant_id, body, status, moderated_at)
SELECT p.id, ep.id, v.body, v.status, CASE WHEN v.status='approved' THEN now() - interval '4 days' ELSE NULL END
FROM (VALUES
  ('draft-neighbourhood-greening', 'p1@example.org', 'Love this initiative — please prioritise the western streets which have very little shade.', 'approved'),
  ('draft-neighbourhood-greening', 'p4@example.org', 'Will there be consultation drop-in sessions in the evening for people who work?', 'pending')
) AS v(slug, email, body, status)
JOIN property.engagement_project p ON p.slug = v.slug
JOIN property.engagement_participant ep ON ep.email = v.email
WHERE NOT EXISTS (SELECT 1 FROM property.engagement_comment c WHERE c.project_id = p.id AND c.body = v.body);

-- --- Page views (spread over recent days, for date-range analytics) ----------
INSERT INTO property.engagement_pageview (project_id, occurred_at)
SELECT p.id, now() - (g || ' hours')::interval
FROM property.engagement_project p
CROSS JOIN generate_series(1, 30) AS g
WHERE p.slug IN ('draft-neighbourhood-greening','main-street-upgrade')
  AND NOT EXISTS (SELECT 1 FROM property.engagement_pageview pv WHERE pv.project_id = p.id);
-- @demo-end
