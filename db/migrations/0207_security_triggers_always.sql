-- =============================================================================
-- 0207 — the triggers a bulk load must never be able to switch off.
--
-- ---- WHAT THIS IS ABOUT ------------------------------------------------------
-- Migration 0198 gave the cutover loaders a fast path: inside its own
-- transaction the loader sets `session_replication_role = replica`, which stops
-- row triggers firing, and the datasets that use it go about eight times faster
-- for it. 0198 then lists, carefully, which triggers it is SAFE to skip — the
-- audit rows for a hundred thousand migrated properties are a copy of the file,
-- not an audit trail — and marks the ones needed for correctness ENABLE ALWAYS
-- so they fire under replica role too.
--
-- That reasoning was done for the PROPERTY tables, which were the only ones a
-- loader touched at the time. It was never done for the tables that hold the
-- security model, and `session_replication_role = replica` does not care which
-- schema a trigger is in: it silences all of them.
--
-- So today the staff sign-in loader creates and updates platform.app_user rows
-- with the audit trigger firing only because that particular loader happens not
-- to call ctx.fast(). Nothing states that as a rule, nothing tests it, and the
-- next loader written in a hurry — or a fast path added to this one for a
-- council with 4,000 staff — would silently produce accounts, roles and role
-- grants with NO AUDIT ROW AT ALL. "Who created this administrator account?"
-- would have no answer, and there would be nothing to notice that it had no
-- answer.
--
-- The same argument applies to two triggers that are not audit at all but are
-- the mechanism by which confidentiality holds:
--
--   * property.gov_report_confidentiality_cascade and
--     property.gov_item_confidentiality_cascade push a confidentiality change
--     down onto the agenda item, the resolution and the minute item, and
--     UNPUBLISH a resolution that has just become confidential. If they were
--     skipped, a report could be marked confidential while the resolution it
--     produced stayed in the public decision register. The public VIEWS re-derive
--     confidentiality from all three tables, so they would still be correct — but
--     a defence that depends on a trigger firing should say so rather than hope.
--
--   * property.public_holiday_latch marks a row as hand-edited so a later
--     recompute cannot quietly overwrite somebody's decision. Losing that turns
--     "we do not observe that day" back into 2.5x on a pay run.
--
-- ---- WHY ENABLE ALWAYS IS THE RIGHT INSTRUMENT -------------------------------
-- It is not a permission and it is not a lock: it is the trigger saying "I am
-- part of what this row MEANS, not an optimisation". A migration is allowed to
-- go fast; it is not allowed to change what a row means. Every trigger promoted
-- here is a cheap AFTER-or-BEFORE trigger on the row being written, and the
-- tables involved are ones a cutover writes in the hundreds, not the millions,
-- so the cost is not measurable.
--
-- ---- WHY IT IS WRAPPED ------------------------------------------------------
-- ALTER TABLE … ENABLE ALWAYS TRIGGER needs ownership of the table. LGERP ships
-- connecting as the database owner so it normally has it, but a council that
-- hardened their install may run migrations as somebody else. A migration that
-- cannot tighten a trigger must not refuse to install the release; it says so
-- and moves on, exactly as 0198 does for the same reason.
-- =============================================================================

DO $$
DECLARE
  t record;
  n int := 0;
  skipped int := 0;
BEGIN
  FOR t IN
    SELECT * FROM (VALUES
      -- The security model. Every one of these answers "who did this, and when?"
      -- about an account, a role, a permission grant or the council identity.
      ('platform.app_user',        'trg_audit_app_user_ins_del'),
      ('platform.app_user',        'trg_audit_app_user_upd'),
      ('platform.app_role',        'trg_audit_app_role'),
      ('platform.role',            'trg_audit_role'),
      ('platform.role_permission', 'trg_audit_role_permission'),
      ('platform.user_role',       'trg_audit_user_role'),
      ('platform.auth_policy',     'trg_audit_auth_policy'),
      ('platform.sso_config',      'trg_audit_sso_config'),
      ('platform.council',         'trg_audit_council_ins_del'),
      ('platform.council',         'trg_audit_council_upd'),
      -- Confidentiality, which is a rule about what a row means rather than a
      -- record of it having changed.
      ('property.gov_report',      'trg_gov_report_conf_cascade'),
      ('property.agenda_item',     'trg_gov_item_conf_cascade'),
      -- "A person decided this" beats "a rule computed it", including next year.
      ('property.public_holiday',  'trg_public_holiday_latch')
    ) AS v(tbl, trg)
  LOOP
    IF to_regclass(t.tbl) IS NULL THEN CONTINUE; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
       WHERE c.oid = t.tbl::regclass AND g.tgname = t.trg AND NOT g.tgisinternal
    ) THEN CONTINUE; END IF;
    BEGIN
      EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER %I', t.tbl, t.trg);
      n := n + 1;
    EXCEPTION WHEN OTHERS THEN                       -- in practice: not the owner
      skipped := skipped + 1;
    END;
  END LOOP;
  IF skipped > 0 THEN
    RAISE NOTICE 'Security triggers: % promoted to ENABLE ALWAYS, % could not be (this connection does not own those tables). The triggers still fire for ordinary work; only a bulk load could skip them.', n, skipped;
  ELSE
    RAISE NOTICE 'Security triggers: % promoted to ENABLE ALWAYS.', n;
  END IF;
END $$;
