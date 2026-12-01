/* =============================================================================
 * 0401 HISTORY FROM THE OLD SYSTEM: THE PRIOR-YEAR LEDGER, PAY HISTORY, BUDGET
 * AMENDMENTS AND A READ-ONLY ARCHIVE (M21 WP19.01 to WP19.03)
 *
 * A council cannot delete its records, so what it ran before has to come with
 * it, not only the balances it closed on.
 *
 * THE PRIOR-YEAR LEDGER is kept BESIDE the live general ledger, never in it.
 * The opening trial balance already carries the cumulative effect of every one
 * of those years; posting them again as journals would double every balance
 * sheet figure. So each historical line keeps its legacy journal reference,
 * date, account (mapped to the new chart where it can be) and amounts, every
 * legacy journal must balance before any of it loads, and the history is read
 * for prior-year comparatives and enquiry.
 *
 * PAY HISTORY likewise sits beside the live pay runs: a payslip from 2019 must
 * not be counted in this year's year-to-date figures, in STP, or in the leave
 * accruals. It keeps the gross, tax, super, deductions, net and hours, and the
 * lines of the payslip as they were.
 *
 * BUDGET AMENDMENTS are loaded as the separate adjustment records the budget
 * review already keeps, each with its legacy reference and the resolution that
 * made it, so the adopted budget and every change to it stay distinguishable.
 *
 * THE ARCHIVE holds anything else the old system knew (a rates notice history,
 * a correspondence register, an old licence register) as read-only records,
 * searchable by staff who may see that module, and linked to the property or
 * customer they are about.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.gl_history_line (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_system   text NOT NULL DEFAULT 'legacy',
  journal_ref     text NOT NULL,
  line_no         integer NOT NULL DEFAULT 1,
  txn_date        date NOT NULL,
  financial_year  text NOT NULL,
  period_no       integer,
  legacy_account  text NOT NULL,
  account_id      uuid REFERENCES property.gl_account(id) ON DELETE SET NULL,
  cost_centre_id  uuid REFERENCES property.gl_cost_centre(id) ON DELETE SET NULL,
  debit           numeric NOT NULL DEFAULT 0,
  credit          numeric NOT NULL DEFAULT 0,
  narration       text,
  source_module   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gl_history_line_uk UNIQUE (source_system, journal_ref, line_no)
);
CREATE INDEX IF NOT EXISTS idx_gl_history_year_account ON property.gl_history_line (financial_year, account_id);
CREATE INDEX IF NOT EXISTS idx_gl_history_date ON property.gl_history_line (txn_date);

CREATE TABLE IF NOT EXISTS property.payroll_history (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_system    text NOT NULL DEFAULT 'legacy',
  legacy_ref       text NOT NULL,
  employee_id      uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  employee_number  text NOT NULL,
  pay_date         date NOT NULL,
  period_start     date,
  period_end       date,
  gross            numeric NOT NULL DEFAULT 0,
  tax              numeric NOT NULL DEFAULT 0,
  super_amount     numeric NOT NULL DEFAULT 0,
  deductions       numeric NOT NULL DEFAULT 0,
  net              numeric NOT NULL DEFAULT 0,
  hours            numeric,
  lines            jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payroll_history_uk UNIQUE (source_system, legacy_ref)
);
CREATE INDEX IF NOT EXISTS idx_payroll_history_emp ON property.payroll_history (employee_id, pay_date);

ALTER TABLE property.budget_adjustment ADD COLUMN IF NOT EXISTS legacy_ref text;
ALTER TABLE property.budget_adjustment ADD COLUMN IF NOT EXISTS resolution text;
ALTER TABLE property.budget_adjustment ADD COLUMN IF NOT EXISTS adjusted_on date;
CREATE UNIQUE INDEX IF NOT EXISTS uq_budget_adjustment_legacy ON property.budget_adjustment (legacy_ref) WHERE legacy_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS property.legacy_archive_record (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_system   text NOT NULL DEFAULT 'legacy',
  module          text NOT NULL,
  record_type     text NOT NULL,
  legacy_ref      text NOT NULL,
  title           text NOT NULL,
  record_date     date,
  property_id     uuid REFERENCES property.property(id) ON DELETE SET NULL,
  customer_id     uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  property_ref    text,
  customer_ref    text,
  data            jsonb NOT NULL DEFAULT '{}'::jsonb,
  search_text     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT legacy_archive_uk UNIQUE (source_system, module, record_type, legacy_ref)
);
CREATE INDEX IF NOT EXISTS idx_legacy_archive_module ON property.legacy_archive_record (module, record_date);
CREATE INDEX IF NOT EXISTS idx_legacy_archive_property ON property.legacy_archive_record (property_id);
CREATE INDEX IF NOT EXISTS idx_legacy_archive_customer ON property.legacy_archive_record (customer_id);

/* History is read-only once loaded: only the migration loader (which reverts
   by deleting what it inserted) writes it, and every change is audited. */
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['gl_history_line','payroll_history','legacy_archive_record'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

/* Program registrations brought across from the incumbent venue and programs
   system (BR-18) keep their reference there, so a second trial load updates
   the first rather than registering the child twice. */
ALTER TABLE property.venue_program_registration ADD COLUMN IF NOT EXISTS legacy_ref text;
ALTER TABLE property.venue_program_registration ADD COLUMN IF NOT EXISTS legacy_paid numeric(12,2);
CREATE UNIQUE INDEX IF NOT EXISTS uq_venue_program_registration_legacy ON property.venue_program_registration (legacy_ref) WHERE legacy_ref IS NOT NULL;
