-- =============================================================================
-- 0188_audit_permission_changes.sql
--
-- Puts the platform's ACCESS-CONTROL tables under the same row-level audit as
-- the property register.
--
-- WHY
-- "Who gave this person the ability to write off rates, and when?" is the first
-- question an internal auditor asks, and across 186 migrations there was no
-- answer to it. audit.audit_log has covered property, parcels, attributes and
-- the field configuration since migration 0005; platform.app_user, app_role,
-- role, role_permission and user_role were covered by nothing. A role could be
-- granted 'rates.writeoff', used, and quietly narrowed again, and the system
-- would hold no record that it had ever happened — while the write-off itself
-- was audited in full, which is the wrong half of the story to keep.
--
-- TWO THINGS THE ORIGINAL AUDIT FUNCTION COULD NOT DO
--
--   1. COMPOSITE KEYS. audit.log_change() reads the record id out of the row as
--      `->> 'id'`, and audit_log.record_id is NOT NULL. role_permission and
--      user_role are pure join tables keyed by (role_id, permission_id) and
--      (user_id, role_id) — no `id` column at all — so the original function
--      would have failed on the first insert. The new function takes its key
--      columns as a trigger argument and joins them.
--
--   2. SECRETS IN THE HISTORY. platform.app_user holds password_hash. Auditing
--      it verbatim would copy every bcrypt hash a person has ever had into a
--      table that is kept for years — turning an accountability record into a
--      credential archive, and one that outlives the password itself. The new
--      function takes a list of columns to blank, so the history records THAT
--      the password changed (it stays in changed_keys) without recording what
--      it changed to.
--
-- WHY app_user's UPDATE TRIGGER HAS A `WHEN` CLAUSE
-- Every sign-in writes to app_user two or three times: last_login_at, and the
-- failed-login counter and lock being reset. Auditing those would file several
-- full copies of the row per login per user, forever — noise that buries the
-- handful of rows that actually matter, and a real cost on a council with 400
-- staff. The clause lists the columns that change what somebody can DO or WHO
-- they are; login timestamps and lockout counters are not among them (a failed
-- sign-in is already recorded in platform.login_event, which is its own log and
-- is already pruned).
--
-- Additive and idempotent: CREATE OR REPLACE for the function, DROP TRIGGER IF
-- EXISTS before each CREATE TRIGGER, so re-running changes nothing.
-- =============================================================================

CREATE OR REPLACE FUNCTION audit.log_change_ex()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
    v_user    uuid;
    v_old     jsonb;
    v_new     jsonb;
    v_id      text;
    v_keys    text[];
    -- TG_ARGV[0]: comma-separated key columns (default 'id').
    -- TG_ARGV[1]: comma-separated columns whose VALUES must not be stored.
    key_cols  text[] := CASE WHEN TG_NARGS > 0 AND TG_ARGV[0] <> '' THEN string_to_array(TG_ARGV[0], ',') ELSE ARRAY['id'] END;
    redact    text[] := CASE WHEN TG_NARGS > 1 AND TG_ARGV[1] <> '' THEN string_to_array(TG_ARGV[1], ',') ELSE ARRAY[]::text[] END;
    col       text;
BEGIN
    BEGIN
        v_user := nullif(current_setting('app.current_user_id', true), '')::uuid;
    EXCEPTION WHEN others THEN
        v_user := NULL;
    END;

    IF (TG_OP <> 'INSERT') THEN v_old := to_jsonb(OLD); END IF;
    IF (TG_OP <> 'DELETE') THEN v_new := to_jsonb(NEW); END IF;

    -- Which columns actually changed. Computed BEFORE redaction, so a password
    -- change is still visible as a change even though its value is not stored.
    IF (TG_OP = 'UPDATE') THEN
        SELECT array_agg(key) INTO v_keys
          FROM jsonb_each(v_new)
         WHERE v_new -> key IS DISTINCT FROM v_old -> key;
    END IF;

    -- The record's identity: one column, or several joined, so a join table
    -- keyed by two foreign keys still produces a stable, readable record_id.
    SELECT string_agg(COALESCE(COALESCE(v_new, v_old) ->> t.col, ''), '|' ORDER BY t.ord)
      INTO v_id
      FROM unnest(key_cols) WITH ORDINALITY AS t(col, ord);

    FOREACH col IN ARRAY redact LOOP
        IF v_old ? col THEN v_old := jsonb_set(v_old, ARRAY[col], '"[redacted]"'); END IF;
        IF v_new ? col THEN v_new := jsonb_set(v_new, ARRAY[col], '"[redacted]"'); END IF;
    END LOOP;

    INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, old_data, new_data, changed_keys)
    VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, COALESCE(v_id, ''), lower(TG_OP), v_user, v_old, v_new, v_keys);

    IF (TG_OP = 'DELETE') THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$fn$;

-- ---- Staff accounts ---------------------------------------------------------
-- Creation and deletion of an account always matter.
DROP TRIGGER IF EXISTS trg_audit_app_user_ins_del ON platform.app_user;
CREATE TRIGGER trg_audit_app_user_ins_del
  AFTER INSERT OR DELETE ON platform.app_user
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', 'password_hash');

-- Changes that alter what the account can do, or who it is. Explicitly NOT
-- last_login_at / failed_login_count / locked_until — see the note above.
DROP TRIGGER IF EXISTS trg_audit_app_user_upd ON platform.app_user;
CREATE TRIGGER trg_audit_app_user_upd
  AFTER UPDATE ON platform.app_user
  FOR EACH ROW WHEN (
       OLD.role_id              IS DISTINCT FROM NEW.role_id
    OR OLD.is_active            IS DISTINCT FROM NEW.is_active
    OR OLD.is_service_account   IS DISTINCT FROM NEW.is_service_account
    OR OLD.username             IS DISTINCT FROM NEW.username
    OR OLD.email                IS DISTINCT FROM NEW.email
    OR OLD.display_name         IS DISTINCT FROM NEW.display_name
    OR OLD.password_hash        IS DISTINCT FROM NEW.password_hash
    OR OLD.external_idp         IS DISTINCT FROM NEW.external_idp
    OR OLD.must_change_password IS DISTINCT FROM NEW.must_change_password)
  EXECUTE FUNCTION audit.log_change_ex('id', 'password_hash');

-- ---- Roles ------------------------------------------------------------------
-- app_role.permissions is the array that decides everything, so every change to
-- one of these rows is audited in full.
DROP TRIGGER IF EXISTS trg_audit_app_role ON platform.app_role;
CREATE TRIGGER trg_audit_app_role
  AFTER INSERT OR UPDATE OR DELETE ON platform.app_role
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');

DROP TRIGGER IF EXISTS trg_audit_role ON platform.role;
CREATE TRIGGER trg_audit_role
  AFTER INSERT OR UPDATE OR DELETE ON platform.role
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');

-- ---- Grants (join tables, no id column) -------------------------------------
DROP TRIGGER IF EXISTS trg_audit_role_permission ON platform.role_permission;
CREATE TRIGGER trg_audit_role_permission
  AFTER INSERT OR UPDATE OR DELETE ON platform.role_permission
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('role_id,permission_id', '');

DROP TRIGGER IF EXISTS trg_audit_user_role ON platform.user_role;
CREATE TRIGGER trg_audit_user_role
  AFTER INSERT OR UPDATE OR DELETE ON platform.user_role
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('user_id,role_id', '');
