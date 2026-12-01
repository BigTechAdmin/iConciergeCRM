/* =============================================================================
 * THE ONE-TIME PASSWORD LINK, IN THE CATALOGUE WITH EVERY OTHER NOTICE.
 *
 * Idempotent, reference data, the same shape as 0134, which this follows.
 *
 * An officer can email a resident a link to set their own resident app
 * password (migration 0440). Every email a resident receives can be worded by
 * the council, so this one is listed on Notices to Residents too.
 *
 * The link itself is not governed by the wording, for the reason 0134 gives
 * about the confirmation code: a saved template that left `{link}` out would
 * send a password email with no way to set a password in it. The sending
 * service appends the link unless the council's wording already places it.
 * See portal-password/password-link.service.ts.
 * ===========================================================================*/

INSERT INTO platform.message_event (key, module_code, name, description, category_code, topic_code, sort_order, sample) VALUES
  ('portal_account.password_link', 'portal', 'Set your resident app password',
   'An officer sends a resident a link to set their own resident app password, from the customer record. The link works once and stops working after the time shown. The link itself is always included, whatever this wording says.',
   'general', NULL, 301,
   '{"residentName":"Jo Whitlam","email":"j.whitlam@example.com","link":"https://residents.example.nsw.gov.au/#setPassword=example","expiresInHours":"24"}')
ON CONFLICT (key) DO NOTHING;

INSERT INTO platform.message_field (event_key, field, label, example, sort_order)
SELECT e.key,
       f.key,
       initcap(regexp_replace(regexp_replace(f.key, '([a-z])([A-Z])', '\1 \2', 'g'), '_', ' ', 'g')),
       f.value #>> '{}',
       100 + (row_number() OVER (PARTITION BY e.key ORDER BY f.key))::int
  FROM platform.message_event e
  CROSS JOIN LATERAL jsonb_each(e.sample) AS f(key, value)
ON CONFLICT (event_key, field) WHERE event_key IS NOT NULL DO UPDATE
   SET example = EXCLUDED.example;
