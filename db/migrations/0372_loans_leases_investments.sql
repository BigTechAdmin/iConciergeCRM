-- =============================================================================
-- 0372  LOANS THROUGH ACCOUNTS PAYABLE, AASB 16 LEASE LIABILITIES, PROPOSED
--       LOANS AND INTEREST ALLOCATION, AND INVESTMENT MATURITY ALERTS
--
-- Requirements list v0.1, Release 2, M07 WP02.11, WP02.12, WP02.21, WP02.22
-- and WP02.23.
--
-- LOANS. A loan can name its lender as an accounts payable creditor; its
-- repayments due by a date are then raised as AP bills (principal to the loan
-- liability, interest to the borrowing costs account) and paid in the
-- ordinary payment run. When the bill is paid the repayment is recorded as
-- paid, by the trigger below, whichever payment path paid it.
--
-- A loan can be PROPOSED: it carries a schedule for budget and long-term
-- financial plan modelling, and posts nothing until it is drawn down.
--
-- A loan's interest can be shared across business units by usage percentage;
-- the shares must add to 100.
--
-- LEASES (AASB 16). A lease liability is the present value of the lease
-- payments at the incremental borrowing rate, amortised with the same
-- schedule as a loan. Recognition debits the right-of-use asset and credits
-- the lease liability; each payment (directly, or as an AP bill to the lessor)
-- splits into principal and interest.
-- =============================================================================
ALTER TABLE property.borrowing
  ADD COLUMN IF NOT EXISTS creditor_id uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL;
ALTER TABLE property.borrowing DROP CONSTRAINT IF EXISTS borrowing_status_chk;
ALTER TABLE property.borrowing ADD CONSTRAINT borrowing_status_chk CHECK (status IN ('proposed', 'active', 'repaid', 'cancelled'));
ALTER TABLE property.borrowing_repayment
  ADD COLUMN IF NOT EXISTS ap_invoice_id uuid REFERENCES property.ap_invoice(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS bill_number text;

CREATE TABLE IF NOT EXISTS property.borrowing_allocation (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  borrowing_id  uuid NOT NULL REFERENCES property.borrowing(id) ON DELETE CASCADE,
  business_unit text NOT NULL,
  percent       numeric(6,3) NOT NULL,
  CONSTRAINT borrowing_allocation_pct_chk CHECK (percent > 0 AND percent <= 100),
  CONSTRAINT uq_borrowing_allocation UNIQUE (borrowing_id, business_unit)
);

CREATE TABLE IF NOT EXISTS property.lease_liability (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference              text NOT NULL UNIQUE,
  lessor                 text NOT NULL,
  description            text,
  creditor_id            uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL,
  asset_id               uuid,
  commencement_date      date NOT NULL,
  term_months            int NOT NULL,
  payment_amount         numeric(14,2) NOT NULL,
  payment_frequency      text NOT NULL DEFAULT 'monthly',
  discount_rate          numeric(7,4) NOT NULL,
  initial_liability      numeric(14,2) NOT NULL,
  rou_account_code       text NOT NULL DEFAULT '1700',
  liability_account_code text NOT NULL DEFAULT '2650',
  interest_account_code  text NOT NULL DEFAULT '5750',
  status                 text NOT NULL DEFAULT 'active',
  recognition_journal_id uuid,
  created_by             uuid,
  created_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lease_liability_freq_chk CHECK (payment_frequency IN ('monthly', 'quarterly', 'annual')),
  CONSTRAINT lease_liability_status_chk CHECK (status IN ('active', 'ended', 'cancelled')),
  CONSTRAINT lease_liability_amount_chk CHECK (payment_amount > 0 AND term_months > 0 AND discount_rate >= 0)
);

CREATE TABLE IF NOT EXISTS property.lease_liability_payment (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lease_id         uuid NOT NULL REFERENCES property.lease_liability(id) ON DELETE CASCADE,
  seq              int NOT NULL,
  due_date         date NOT NULL,
  opening_balance  numeric(14,2) NOT NULL,
  principal        numeric(14,2) NOT NULL,
  interest         numeric(14,2) NOT NULL,
  total            numeric(14,2) NOT NULL,
  closing_balance  numeric(14,2) NOT NULL,
  is_paid          boolean NOT NULL DEFAULT false,
  paid_date        date,
  gl_journal_id    uuid,
  ap_invoice_id    uuid REFERENCES property.ap_invoice(id) ON DELETE SET NULL,
  bill_number      text,
  CONSTRAINT uq_lease_payment UNIQUE (lease_id, seq)
);

/* A repayment or lease payment raised as an AP bill is paid when its bill is. */
CREATE OR REPLACE FUNCTION property.ap_bill_paid_settles() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.status = 'paid' AND COALESCE(OLD.status, '') <> 'paid' THEN
    UPDATE property.borrowing_repayment SET is_paid = true, paid_date = COALESCE(paid_date, current_date) WHERE ap_invoice_id = NEW.id AND NOT is_paid;
    UPDATE property.lease_liability_payment SET is_paid = true, paid_date = COALESCE(paid_date, current_date) WHERE ap_invoice_id = NEW.id AND NOT is_paid;
    UPDATE property.borrowing b SET status = 'repaid'
     WHERE b.status = 'active' AND EXISTS (SELECT 1 FROM property.borrowing_repayment r WHERE r.borrowing_id = b.id AND r.ap_invoice_id = NEW.id)
       AND NOT EXISTS (SELECT 1 FROM property.borrowing_repayment r WHERE r.borrowing_id = b.id AND NOT r.is_paid);
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_ap_bill_paid_settles ON property.ap_invoice;
CREATE TRIGGER trg_ap_bill_paid_settles AFTER UPDATE OF status ON property.ap_invoice FOR EACH ROW EXECUTE FUNCTION property.ap_bill_paid_settles();

INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code)
SELECT v.code, v.name, v.t, v.side, false, v.so, v.parent FROM (VALUES
  ('1700', 'Right-of-Use Assets', 'asset', 'debit', 45, '1000'),
  ('2650', 'Lease Liabilities', 'liability', 'credit', 89, '2000'),
  ('5750', 'Lease Interest', 'expense', 'debit', 80, '5000')) AS v(code, name, t, side, so, parent)
WHERE EXISTS (SELECT 1 FROM property.gl_account WHERE code = '2600')
ON CONFLICT (code) DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_lease_liability ON property.lease_liability;
CREATE TRIGGER trg_audit_lease_liability AFTER INSERT OR UPDATE OR DELETE ON property.lease_liability FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_borrowing_allocation ON property.borrowing_allocation;
CREATE TRIGGER trg_audit_borrowing_allocation AFTER INSERT OR UPDATE OR DELETE ON property.borrowing_allocation FOR EACH ROW EXECUTE FUNCTION audit.log_change();
