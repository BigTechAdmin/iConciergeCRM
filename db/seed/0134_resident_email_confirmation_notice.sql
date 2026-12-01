/* =============================================================================
 * THE CONFIRMATION CODE, IN THE CATALOGUE WITH EVERY OTHER NOTICE.
 *
 * Idempotent, reference data, no demonstration fence, the same shape as 0116,
 * 0118 and 0122, which this extends.
 *
 * ===================== WHY THIS IS NOT PART OF 0116 OR 0118 ==================
 *
 * A seed is recorded as applied by FILENAME and is never read again, so adding
 * this to an earlier file would give it to a fresh install and to nobody else:
 * every council already running LGERP would have a Notices to Residents screen
 * that does not list a notice their system sends.
 *
 * ========================== WHAT THIS NOTICE IS ==============================
 *
 * A resident can now prove the email address the council holds for them, and
 * can change the address they sign in with. Both send a six-digit code to the
 * address being proven. It is the one email in the product whose wording was
 * typed into the service that sends it, and the rule in this product is that
 * every email a resident receives can be worded by the council.
 *
 * ================ THE ONE THING THE WORDING DOES NOT GOVERN ==================
 *
 * The code itself. A council that saved a template leaving `{code}` out would
 * be sending a confirmation email with no confirmation in it, and the resident
 * would be left staring at a code box with nothing to type. So the sending
 * service appends the code to whatever the council wrote unless their wording
 * already places it, checked against the six digits rather than against the
 * field name. See portal/portal-identity.service.ts.
 *
 * `general` with no topic, like the ar.* notices and the two governance ones:
 * the category is the switch, and this is not a notice anybody should be
 * unsubscribing from separately. It is sent because the resident asked for it,
 * moments earlier, in the app.
 * ===========================================================================*/

INSERT INTO platform.message_event (key, module_code, name, description, category_code, topic_code, sort_order, sample) VALUES

  /* portal/portal-identity.service.ts — startVerification. Sent when a resident
     confirms the address the council already holds, and again when they change
     the address their account signs in with (in which case it goes to the NEW
     address, while the account keeps the old one until the code comes back). */
  ('portal_account.email_verification', 'portal', 'Confirm your email address',
   'A resident asks to confirm the email address on their resident app account, or to change the address they sign in with. The code goes to the address being confirmed. The code itself is always included, whatever this wording says.',
   'general', NULL, 300,
   '{"code":"418207","expiresInMinutes":"30","email":"j.whitlam@example.com"}')

ON CONFLICT (key) DO NOTHING;

/* ---------------------------------------------------------------------------
 * THE FIELDS THE WORDING MAY MERGE.
 *
 * The same derivation 0116, 0118 and 0122 do, run again over the whole table
 * for the same reason they each repeat it: those files are recorded as applied
 * and are never read again, so on an existing council their lateral join over
 * `sample` would never see this row and the field picker would offer nothing
 * for it.
 * ------------------------------------------------------------------------- */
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
