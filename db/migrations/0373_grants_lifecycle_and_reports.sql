-- =============================================================================
-- 0373  GRANTS: FUNDERS, RECEIVED AND PROVIDED, THE LIFECYCLE, INVOICED OR
--       DIRECT RECEIPT BY FUNDER, AND FUNDER REPORTS
--
-- Requirements list v0.1, Release 2, M07 WP02.01, WP02.02, WP02.03, WP02.08,
-- WP02.13, WP02.19 and WP02.20.
--
-- A FUNDER is a funding body, with how its grant money arrives: received
-- directly (a deposit against the grant) or invoiced (the council raises an
-- AR invoice to the funder's debtor record for each claim, and the grant
-- records the money as received when that invoice is paid). It also names the
-- report format its acquittals take.
--
-- A GRANT is received by the council or provided by it to a community group.
-- It moves from application to submitted, approved or declined, then active,
-- completed and acquitted, each with its date; it has a responsible officer,
-- a project code, an asset, the council's own contribution and the budget
-- year it belongs to. Grants provided are paid as AP bills to the recipient.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.grant_funder (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL UNIQUE,
  abn             text,
  receipt_method  text NOT NULL DEFAULT 'direct',
  ar_debtor_id    uuid REFERENCES property.ar_debtor(id) ON DELETE SET NULL,
  report_format   text NOT NULL DEFAULT 'standard',
  notes           text,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT grant_funder_method_chk CHECK (receipt_method IN ('direct', 'invoice')),
  CONSTRAINT grant_funder_format_chk CHECK (report_format IN ('standard', 'r2r', 'lrci', 'mrwa', 'dlgsci', 'environment', 'grants_commission'))
);

ALTER TABLE property.grant_award
  ADD COLUMN IF NOT EXISTS funder_id uuid REFERENCES property.grant_funder(id),
  ADD COLUMN IF NOT EXISTS direction text NOT NULL DEFAULT 'received',
  ADD COLUMN IF NOT EXISTS recipient_customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS recipient_creditor_id uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS responsible_officer_id uuid,
  ADD COLUMN IF NOT EXISTS project_code text,
  ADD COLUMN IF NOT EXISTS asset_id uuid REFERENCES property.asset(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS council_contribution numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS budget_year text,
  ADD COLUMN IF NOT EXISTS expense_account_code text NOT NULL DEFAULT '5600',
  ADD COLUMN IF NOT EXISTS application_date date,
  ADD COLUMN IF NOT EXISTS submitted_date date,
  ADD COLUMN IF NOT EXISTS approved_date date,
  ADD COLUMN IF NOT EXISTS declined_date date,
  ADD COLUMN IF NOT EXISTS acquittal_due_date date,
  ADD COLUMN IF NOT EXISTS acquitted_date date;
ALTER TABLE property.grant_award DROP CONSTRAINT IF EXISTS grant_status_chk;
ALTER TABLE property.grant_award ADD CONSTRAINT grant_status_chk
  CHECK (status IN ('application', 'submitted', 'approved', 'declined', 'active', 'completed', 'acquitted', 'cancelled'));
ALTER TABLE property.grant_award DROP CONSTRAINT IF EXISTS grant_direction_chk;
ALTER TABLE property.grant_award ADD CONSTRAINT grant_direction_chk CHECK (direction IN ('received', 'provided'));

ALTER TABLE property.grant_transaction
  ADD COLUMN IF NOT EXISTS job_id uuid REFERENCES property.job(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ar_invoice_id uuid REFERENCES property.ar_invoice(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ap_invoice_id uuid REFERENCES property.ap_invoice(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS property.grant_claim (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id       uuid NOT NULL REFERENCES property.grant_award(id) ON DELETE CASCADE,
  amount         numeric(14,2) NOT NULL,
  description    text,
  ar_invoice_id  uuid REFERENCES property.ar_invoice(id) ON DELETE SET NULL,
  invoice_number text,
  status         text NOT NULL DEFAULT 'invoiced',
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT grant_claim_status_chk CHECK (status IN ('invoiced', 'paid', 'cancelled')),
  CONSTRAINT grant_claim_amount_chk CHECK (amount > 0)
);

/* An invoiced claim is money received for the grant when its invoice is paid.
   The income was recognised when the invoice was raised, so the receipt carries
   no journal of its own. */
CREATE OR REPLACE FUNCTION property.ar_invoice_paid_grant() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.status = 'paid' AND COALESCE(OLD.status, '') <> 'paid' THEN
    INSERT INTO property.grant_transaction (grant_id, txn_type, amount, txn_date, description, ar_invoice_id)
    SELECT gc.grant_id, 'receipt', gc.amount, current_date, 'Paid on invoice ' || COALESCE(gc.invoice_number, ''), NEW.id
      FROM property.grant_claim gc WHERE gc.ar_invoice_id = NEW.id AND gc.status = 'invoiced';
    UPDATE property.grant_claim SET status = 'paid' WHERE ar_invoice_id = NEW.id AND status = 'invoiced';
  ELSIF NEW.status = 'cancelled' AND COALESCE(OLD.status, '') <> 'cancelled' THEN
    UPDATE property.grant_claim SET status = 'cancelled' WHERE ar_invoice_id = NEW.id AND status = 'invoiced';
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_ar_invoice_paid_grant ON property.ar_invoice;
CREATE TRIGGER trg_ar_invoice_paid_grant AFTER UPDATE OF status ON property.ar_invoice FOR EACH ROW EXECUTE FUNCTION property.ar_invoice_paid_grant();

/* Funders named on existing grants become funder records, receipting directly as before. */
INSERT INTO property.grant_funder (name, report_format)
SELECT DISTINCT btrim(funder), CASE WHEN funder ILIKE '%roads to recovery%' THEN 'r2r' WHEN funder ILIKE '%main roads%' THEN 'mrwa' ELSE 'standard' END
  FROM property.grant_award WHERE btrim(COALESCE(funder, '')) <> ''
ON CONFLICT (name) DO NOTHING;
UPDATE property.grant_award g SET funder_id = f.id FROM property.grant_funder f WHERE g.funder_id IS NULL AND btrim(g.funder) = f.name;

DROP TRIGGER IF EXISTS trg_audit_grant_funder ON property.grant_funder;
CREATE TRIGGER trg_audit_grant_funder AFTER INSERT OR UPDATE OR DELETE ON property.grant_funder FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_grant_claim ON property.grant_claim;
CREATE TRIGGER trg_audit_grant_claim AFTER INSERT OR UPDATE OR DELETE ON property.grant_claim FOR EACH ROW EXECUTE FUNCTION audit.log_change();
