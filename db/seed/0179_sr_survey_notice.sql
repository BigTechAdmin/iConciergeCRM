/* =============================================================================
 * The survey after a request is finished (CRM-10): the notice that carries the
 * link, so a council can write its own wording for it. Wired in
 * SurveyService.send, which passes this key and these fields.
 * ===========================================================================*/
INSERT INTO platform.message_event (key, module_code, name, description, category_code, topic_code, sort_order, sample) VALUES
  ('service_request.survey', 'service_requests', 'Survey after a request is finished',
   'Sent once when a finished request is chosen for the customer survey. It carries a link that works once, with no sign in.',
   'service_updates', 'service_requests', 35,
   '{"reference":"SR-004218","typeName":"Pothole","location":"9 Poplar Avenue, Elizabeth Hills","surveyLink":"https://council.example/api/public/survey/srv.DEMO.example","expiresDays":"14"}')
ON CONFLICT (key) DO NOTHING;

INSERT INTO platform.message_field (event_key, field, label, example, sort_order)
SELECT e.key, f.key,
       initcap(regexp_replace(regexp_replace(f.key, '([a-z])([A-Z])', '\1 \2', 'g'), '_', ' ', 'g')),
       f.value #>> '{}',
       100 + (row_number() OVER (PARTITION BY e.key ORDER BY f.key))::int
  FROM platform.message_event e
  CROSS JOIN LATERAL jsonb_each(e.sample) AS f(key, value)
 WHERE e.key = 'service_request.survey'
ON CONFLICT (event_key, field) WHERE event_key IS NOT NULL DO UPDATE SET example = EXCLUDED.example;
