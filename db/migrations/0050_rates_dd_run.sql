-- =============================================================================
-- 0050_rates_dd_run.sql  —  Direct debit run + bank (ABA) file.
--
-- A direct-debit run processes the direct-debit arrangements that are due,
-- records a payment against each (advancing its schedule) and stores the run so
-- the bank direct-entry (ABA) file can be regenerated. One row per run.
-- =============================================================================

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
    ('DD_RUN_NUMBER', 'Direct Debit Run Number', 'DD', 1, 5)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.direct_debit_run (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_number    text NOT NULL,
  run_date      date NOT NULL DEFAULT current_date,
  item_count    int NOT NULL DEFAULT 0,
  total_amount  numeric NOT NULL DEFAULT 0,
  items         jsonb NOT NULL DEFAULT '[]',   -- snapshot of the debited items (for regenerating the ABA file)
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_dd_run_number ON property.direct_debit_run (run_number);
CREATE INDEX IF NOT EXISTS idx_dd_run_date ON property.direct_debit_run (run_date);

CREATE TRIGGER trg_dd_run_ts BEFORE INSERT OR UPDATE ON property.direct_debit_run FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

DROP TRIGGER IF EXISTS trg_audit_dd_run ON property.direct_debit_run;
CREATE TRIGGER trg_audit_dd_run AFTER INSERT OR UPDATE OR DELETE
  ON property.direct_debit_run FOR EACH ROW EXECUTE FUNCTION audit.log_change();
