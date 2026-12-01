-- =============================================================================
-- 0334  RESTORE TESTS: proof that a backup can be put back
--
-- Requirements list v0.1, Release 1, M03: WP18.04 and WP18.11 (a documented
-- recovery time objective and a disaster recovery plan tested at least
-- annually), WF-H3 and BR-E02 (a restore test with its date and outcome,
-- repeated quarterly; RTO 8 hours, RPO 24 hours).
--
-- A backup nobody has restored is a hope. Restore-Test.bat takes the newest
-- production backup, restores it into a scratch database on the same server,
-- checks what came back against the live database, drops the scratch copy,
-- and records the result here: when, which file, how old the backup was (the
-- data that would have been lost, against the 24 hour RPO), how long the
-- restore took (against the 8 hour RTO), what was compared, and pass or fail.
-- A restore rehearsed by hand (a DR exercise on another machine) is recorded
-- here too, from System Health.
-- =============================================================================

CREATE TABLE IF NOT EXISTS platform.restore_test (
  id                 bigserial PRIMARY KEY,
  tested_at          timestamptz NOT NULL DEFAULT now(),
  method             text NOT NULL,
  backup_file        text,
  backup_taken_at    timestamptz,
  backup_age_hours   numeric(10,2),
  restore_minutes    numeric(10,2),
  tables_restored    integer,
  tables_expected    integer,
  checks             jsonb NOT NULL DEFAULT '[]'::jsonb,
  outcome            text NOT NULL,
  rpo_met            boolean,
  rto_met            boolean,
  host               text,
  notes              text,
  recorded_by        uuid,
  CONSTRAINT restore_test_method_chk  CHECK (method IN ('scripted','manual')),
  CONSTRAINT restore_test_outcome_chk CHECK (outcome IN ('pass','fail','partial'))
);
CREATE INDEX IF NOT EXISTS ix_restore_test_at ON platform.restore_test (tested_at DESC);
COMMENT ON TABLE platform.restore_test IS
  'Each time a backup was restored to prove it works: when, which backup, how old it was, how long it took, what was checked, and the outcome.';

DROP TRIGGER IF EXISTS trg_audit_restore_test ON platform.restore_test;
CREATE TRIGGER trg_audit_restore_test AFTER INSERT OR UPDATE OR DELETE ON platform.restore_test
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');

-- ---- Exit export (WP18.05, WP18.12, BR-E07) -------------------------------------
/* Every full export of the council's data, for the day the council leaves, or
   a rehearsal of it: when, by whom, where it was written, how many tables,
   rows and files, and whether it finished. */
CREATE TABLE IF NOT EXISTS platform.exit_export (
  id            bigserial PRIMARY KEY,
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  status        text NOT NULL DEFAULT 'running',
  folder        text,
  tables        integer,
  rows_written  bigint,
  files_written integer,
  bytes_written bigint,
  problems      jsonb NOT NULL DEFAULT '[]'::jsonb,
  started_by    uuid,
  CONSTRAINT exit_export_status_chk CHECK (status IN ('running','finished','finished_with_problems','failed'))
);
DROP TRIGGER IF EXISTS trg_audit_exit_export ON platform.exit_export;
CREATE TRIGGER trg_audit_exit_export AFTER INSERT OR UPDATE OR DELETE ON platform.exit_export
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');

-- WF-H9: exporting the sign-in log is recorded beside the other audit exports.
ALTER TABLE audit.audit_access DROP CONSTRAINT IF EXISTS audit_access_kind_chk;
ALTER TABLE audit.audit_access ADD CONSTRAINT audit_access_kind_chk
  CHECK (kind IN ('enquiry_export','report_export','integrity_check','seal','signin_export'));
