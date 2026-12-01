/* =============================================================================
 * 0381 SUPPLIER AND BILL CONTROLS (M09 WP05.01 to WP05.11, WP05.21, WP05.24)
 *
 * SUPPLIERS. Flags a council reports spend by (Aboriginal or Torres Strait
 * Islander business, local, subject to contractor superannuation, and any
 * category of its own), the contractor's super fund, BPAY and card details for
 * the new payment methods, and a status: active, inactive (out of the lists, no
 * new bills) or closed (no new bills and no payments), with the reason.
 *
 * PAYEES WHO ARE NOT SUPPLIERS. A staff member being reimbursed, a customer
 * being refunded or a one-off payee is a creditor of a different type, so every
 * AP control (approval, payment run, remittance, bank file) applies to them
 * and supplier reports leave them out.
 *
 * BILLS. Whether the invoice was issued to the council, the approval step
 * (awaiting approval, approved or declined, by whom and when), labour on a line
 * (what contractor super is worked out on), and coding to plant and stock.
 *
 * PAYMENTS. BPAY, direct debit and card beside EFT and cheque, and a payment
 * that failed at the bank can be cancelled with the reason, which puts the
 * bills back to unpaid.
 * ========================================================================== */
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS creditor_type text NOT NULL DEFAULT 'supplier';
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS status_reason text;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS is_indigenous boolean NOT NULL DEFAULT false;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS is_local boolean;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS contractor_super boolean NOT NULL DEFAULT false;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS super_fund_name text;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS super_fund_abn text;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS super_fund_usi text;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS super_member_number text;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS contractor_tfn_held boolean NOT NULL DEFAULT false;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS bpay_biller text;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS bpay_crn text;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS employee_id uuid;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS flags text[] NOT NULL DEFAULT '{}';
DO $$ BEGIN
  ALTER TABLE property.ap_creditor ADD CONSTRAINT ap_creditor_type_chk CHECK (creditor_type IN ('supplier', 'staff', 'customer', 'one_off'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE property.ap_creditor ADD CONSTRAINT ap_creditor_status_chk CHECK (status IN ('active', 'inactive', 'closed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE property.ap_creditor ADD CONSTRAINT ap_creditor_method_chk CHECK (payment_method IN ('eft', 'cheque', 'bpay', 'direct_debit', 'card'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
UPDATE property.ap_creditor SET status = 'inactive' WHERE is_active = false AND status = 'active';

CREATE TABLE IF NOT EXISTS property.ap_supplier_flag (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  is_active   boolean NOT NULL DEFAULT true
);
INSERT INTO property.ap_supplier_flag (code, name) VALUES
  ('social_enterprise', 'Social enterprise'), ('disability_enterprise', 'Australian disability enterprise'), ('small_business', 'Small business')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS property.ap_settings (
  id                    int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  local_postcodes       text[] NOT NULL DEFAULT '{}',
  require_bill_approval boolean NOT NULL DEFAULT false,
  contractor_super_rate numeric(6,3) NOT NULL DEFAULT 12.000,
  updated_at            timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.ap_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

ALTER TABLE property.ap_invoice ADD COLUMN IF NOT EXISTS issued_to_council boolean;
ALTER TABLE property.ap_invoice ADD COLUMN IF NOT EXISTS approved_by uuid;
ALTER TABLE property.ap_invoice ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE property.ap_invoice ADD COLUMN IF NOT EXISTS declined_reason text;
ALTER TABLE property.ap_invoice ADD COLUMN IF NOT EXISTS captured_from text;
ALTER TABLE property.ap_invoice ADD COLUMN IF NOT EXISTS duplicate_override_reason text;
ALTER TABLE property.ap_invoice_line ADD COLUMN IF NOT EXISTS labour_amount numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE property.ap_invoice_line ADD COLUMN IF NOT EXISTS plant_id uuid;
ALTER TABLE property.ap_invoice_line ADD COLUMN IF NOT EXISTS stock_item_id uuid;
ALTER TABLE property.ap_invoice_line ADD COLUMN IF NOT EXISTS purchase_order_id uuid;
ALTER TABLE property.ap_invoice_line ADD COLUMN IF NOT EXISTS job_id uuid;
CREATE INDEX IF NOT EXISTS idx_ap_invoice_supplier_ref ON property.ap_invoice (creditor_id, upper(regexp_replace(COALESCE(supplier_ref, ''), '[^A-Za-z0-9]', '', 'g')));

CREATE TABLE IF NOT EXISTS property.ap_invoice_approval (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id  uuid NOT NULL REFERENCES property.ap_invoice(id) ON DELETE CASCADE,
  decision    text NOT NULL CHECK (decision IN ('submitted', 'approved', 'declined')),
  note        text,
  decided_by  uuid,
  decided_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ap_invoice_approval ON property.ap_invoice_approval (invoice_id, decided_at);

ALTER TABLE property.ap_payment ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'paid';
ALTER TABLE property.ap_payment ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE property.ap_payment ADD COLUMN IF NOT EXISTS cancelled_by uuid;
ALTER TABLE property.ap_payment ADD COLUMN IF NOT EXISTS cancel_reason text;
ALTER TABLE property.ap_payment ADD COLUMN IF NOT EXISTS reversal_journal_id uuid;
ALTER TABLE property.ap_payment ADD COLUMN IF NOT EXISTS remittance_sent_at timestamptz;
DO $$ BEGIN
  ALTER TABLE property.ap_payment ADD CONSTRAINT ap_payment_status_chk CHECK (status IN ('paid', 'cancelled'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE property.ap_allocation ADD COLUMN IF NOT EXISTS reversed boolean NOT NULL DEFAULT false;

DROP TRIGGER IF EXISTS trg_audit_ap_settings ON property.ap_settings;
CREATE TRIGGER trg_audit_ap_settings AFTER INSERT OR UPDATE OR DELETE ON property.ap_settings FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_ap_invoice_approval ON property.ap_invoice_approval;
CREATE TRIGGER trg_audit_ap_invoice_approval AFTER INSERT OR UPDATE OR DELETE ON property.ap_invoice_approval FOR EACH ROW EXECUTE FUNCTION audit.log_change();
