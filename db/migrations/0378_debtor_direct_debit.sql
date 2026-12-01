/* =============================================================================
 * 0378 DEBTOR DIRECT DEBIT PLANS (M08 WP07.14)
 *
 * An arrangement to pay can be paid by direct debit. The instalment is worked
 * out by the system from the amount owed and either the number of instalments
 * or the date it is to be paid off by, weekly, fortnightly or monthly. The
 * debtor's direct debit authority (account name, BSB, account number and the
 * council's reference for the signed authority) is held on the arrangement,
 * shown masked, and cleared when the debtor's details are erased.
 *
 * A debtor direct debit run takes the instalments due, writes the bank's ABA
 * file (transaction code 13, debit) and receipts each one to the debtor, which
 * moves the arrangement on as any receipt does.
 * ========================================================================== */
ALTER TABLE property.ar_arrangement ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'manual';
ALTER TABLE property.ar_arrangement ADD COLUMN IF NOT EXISTS instalments int;
ALTER TABLE property.ar_arrangement ADD COLUMN IF NOT EXISTS calculated boolean NOT NULL DEFAULT false;
ALTER TABLE property.ar_arrangement ADD COLUMN IF NOT EXISTS dd_account_name text;
ALTER TABLE property.ar_arrangement ADD COLUMN IF NOT EXISTS dd_bsb text;
ALTER TABLE property.ar_arrangement ADD COLUMN IF NOT EXISTS dd_account text;
ALTER TABLE property.ar_arrangement ADD COLUMN IF NOT EXISTS dd_authority_ref text;
DO $$ BEGIN
  ALTER TABLE property.ar_arrangement ADD CONSTRAINT ar_arr_payment_method_chk CHECK (payment_method IN ('manual', 'direct_debit'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE property.ar_arrangement ADD CONSTRAINT ar_arr_dd_details_chk CHECK (payment_method <> 'direct_debit' OR (dd_bsb IS NOT NULL AND dd_account IS NOT NULL AND dd_account_name IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, min_digits, next_value, reset_scope)
VALUES ('AR_DD_RUN_NUMBER', 'Debtor direct debit run', 'ADD-', 5, 1, NULL) ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.ar_direct_debit_run (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_number   text NOT NULL UNIQUE,
  run_date     date NOT NULL,
  item_count   int NOT NULL DEFAULT 0,
  total_amount numeric(14,2) NOT NULL DEFAULT 0,
  items        jsonb NOT NULL DEFAULT '[]',
  failed       jsonb NOT NULL DEFAULT '[]',
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_audit_ar_dd_run ON property.ar_direct_debit_run;
CREATE TRIGGER trg_audit_ar_dd_run AFTER INSERT OR UPDATE OR DELETE ON property.ar_direct_debit_run FOR EACH ROW EXECUTE FUNCTION audit.log_change();
COMMENT ON TABLE property.ar_direct_debit_run IS 'Debtor direct debit runs: the instalments debited, as a snapshot for regenerating the ABA file (WP07.14).';
