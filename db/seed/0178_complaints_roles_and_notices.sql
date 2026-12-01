/* =============================================================================
 * COMPLAINTS AND FEEDBACK (CRM-02), CORRESPONDENCE (CRM-05): ROLES AND NOTICES
 *
 * Idempotent, reference data.
 *
 * A Complaints Officer role holds complaints.restricted, which is the only way
 * to read a complaint about a staff member or about privacy without being its
 * handling officer or a named manager. It is granted to nobody else.
 *
 * The roles that already work service requests can work an ordinary complaint
 * and send correspondence from a record, because that is the same front counter
 * doing the same job. They do NOT get complaints.restricted.
 * ===========================================================================*/
INSERT INTO platform.app_role (code, name, description, permissions, is_system) VALUES
  ('complaints_officer', 'Complaints Officer',
   'Handles complaints, compliments and suggestions, including the restricted ones about staff conduct and privacy, and can name the managers who may also see a restricted complaint.',
   ARRAY['complaints.view','complaints.edit','complaints.restricted','complaints.admin','customers.view','requests.view','correspondence.view','correspondence.templates','privacy.view'], true)
ON CONFLICT (code) DO NOTHING;

UPDATE platform.app_role r
   SET permissions = (SELECT array_agg(DISTINCT p) FROM unnest(r.permissions || ARRAY['complaints.view','complaints.edit','correspondence.view']) p)
 WHERE (r.permissions && ARRAY['requests.*','requests.edit'])
   AND NOT (r.permissions && ARRAY['complaints.view','complaints.*','*']);

UPDATE platform.app_role r
   SET permissions = (SELECT array_agg(DISTINCT p) FROM unnest(r.permissions || ARRAY['complaints.view']) p)
 WHERE r.code IN ('read_only','auditor') AND NOT (r.permissions && ARRAY['complaints.view','complaints.*','*']);

INSERT INTO platform.message_event (key, module_code, name, description, category_code, topic_code, sort_order, sample) VALUES
  ('complaint.acknowledged', 'complaints', 'Complaint or feedback acknowledged',
   'Sent when a complaint, compliment or suggestion is acknowledged, automatically when it is lodged if the council has that switched on.',
   'service_updates', NULL, 310,
   '{"reference":"CF-00012","kind":"Complaint","subject":"Missed bin collection","dueDate":"1 December 2026","message":"We have received your complaint and will look into it."}'),
  ('complaint.updated', 'complaints', 'Complaint or feedback updated',
   'Sent when a complaint moves to a new stage, or an officer sends the customer a message on it.',
   'service_updates', NULL, 311,
   '{"reference":"CF-00012","kind":"Complaint","subject":"Missed bin collection","dueDate":"1 December 2026","message":"Your complaint is now being looked into."}'),
  ('complaint.outcome', 'complaints', 'Complaint outcome',
   'Sent when the outcome of a complaint is sent to the customer.',
   'service_updates', NULL, 312,
   '{"reference":"CF-00012","kind":"Complaint","subject":"Missed bin collection","dueDate":"1 December 2026","message":"Outcome: Upheld."}')
ON CONFLICT (key) DO NOTHING;

INSERT INTO platform.message_field (event_key, field, label, example, sort_order)
SELECT e.key, f.key,
       initcap(regexp_replace(regexp_replace(f.key, '([a-z])([A-Z])', '\1 \2', 'g'), '_', ' ', 'g')),
       f.value #>> '{}',
       100 + (row_number() OVER (PARTITION BY e.key ORDER BY f.key))::int
  FROM platform.message_event e
  CROSS JOIN LATERAL jsonb_each(e.sample) AS f(key, value)
 WHERE e.key LIKE 'complaint.%'
ON CONFLICT (event_key, field) WHERE event_key IS NOT NULL DO UPDATE SET example = EXCLUDED.example;
