-- =============================================================================
-- 0200_council_identity_audit.sql
--
-- The council's NAME and CODE are now settable through the API (Administration →
-- Council Identity), because until now they were not settable at all and the
-- go-live checklist's loudest failure — "this council is still called Demo
-- Regional Council" — had no screen behind it.
--
-- A change to either is a change to the council's legal identity: the name is
-- printed on every rate notice, certificate, invoice, letter and receipt the
-- system issues, and the code is the tenant key every client and every stored
-- secret is bound to. Both belong in the accountability record, and they belong
-- there whether the change came through the screen or from somebody with a psql
-- prompt — which is why this is a TRIGGER and not a line in the controller.
--
-- ---- Why `settings` is redacted ---------------------------------------------
-- The audit function stores a full jsonb snapshot of the row, and
-- platform.council.settings is a blob that holds the SEALED outgoing-mail
-- password, the sealed Microsoft Graph client secret and the plaintext Google
-- Maps API key. Copying that into a table kept for years would turn the
-- accountability record into a credential archive — the exact mistake migration
-- 0188 was written to avoid on platform.app_user. `changed_keys` still names
-- `settings` when it changed, so the fact of a settings change is visible; the
-- values are not.
--
-- The contact block the Council Identity screen owns (ABN, postal address,
-- phone, email, website, payment references) therefore files its OWN audit row,
-- from CouncilIdentityService, carrying only those fields and only their old and
-- new values. That is both safe and far more readable than a jsonb diff.
--
-- ---- Why the UPDATE trigger has a WHEN clause -------------------------------
-- Every GIS setting, map key, resident-app module toggle, mail setting and
-- property default is also an UPDATE on this row. Auditing all of them would
-- bury the two rows that matter — the rename and the re-key — under hundreds
-- that do not. Same reasoning as 0188 and 0191.
--
-- Additive and idempotent: DROP TRIGGER IF EXISTS before each CREATE TRIGGER,
-- so re-running changes nothing.
-- =============================================================================

DROP TRIGGER IF EXISTS trg_audit_council_ins_del ON platform.council;
CREATE TRIGGER trg_audit_council_ins_del
  AFTER INSERT OR DELETE ON platform.council
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', 'settings');

DROP TRIGGER IF EXISTS trg_audit_council_upd ON platform.council;
CREATE TRIGGER trg_audit_council_upd
  AFTER UPDATE ON platform.council
  FOR EACH ROW WHEN (
       OLD.name         IS DISTINCT FROM NEW.name
    OR OLD.code         IS DISTINCT FROM NEW.code
    OR OLD.jurisdiction IS DISTINCT FROM NEW.jurisdiction
    OR OLD.timezone     IS DISTINCT FROM NEW.timezone
    OR OLD.is_active    IS DISTINCT FROM NEW.is_active)
  EXECUTE FUNCTION audit.log_change_ex('id', 'settings');
