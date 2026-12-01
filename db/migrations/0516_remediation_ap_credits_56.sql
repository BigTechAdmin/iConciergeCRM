-- =============================================================================
-- 0516: build 56, remediation plan FIN-01 (supplier credit notes keep the fund
-- and the rest of the coding of the bill line they credit).
--
-- Add-only. A credit note reduces a bill's balance and reverses the expense it
-- credits, line by line, on the same account, fund, cost centre, project and
-- sub project, so special purpose statements by fund stay right after a credit.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.ap_credit_note (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_number text NOT NULL UNIQUE,
  invoice_id    uuid NOT NULL REFERENCES property.ap_invoice(id),
  creditor_id   uuid NOT NULL REFERENCES property.ap_creditor(id),
  credit_date   date NOT NULL DEFAULT current_date,
  supplier_ref  text,
  reason        text NOT NULL,
  subtotal      numeric(14,2) NOT NULL DEFAULT 0,
  gst           numeric(14,2) NOT NULL DEFAULT 0,
  total         numeric(14,2) NOT NULL DEFAULT 0,
  gl_journal_id uuid REFERENCES property.gl_journal(id),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ap_credit_note_invoice ON property.ap_credit_note (invoice_id);

CREATE TABLE IF NOT EXISTS property.ap_credit_note_line (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_id  uuid NOT NULL REFERENCES property.ap_credit_note(id),
  invoice_line_id uuid NOT NULL REFERENCES property.ap_invoice_line(id),
  amount          numeric(14,2) NOT NULL CHECK (amount > 0),
  gst_amount      numeric(14,2) NOT NULL DEFAULT 0,
  fund            text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ap_credit_note_line_line ON property.ap_credit_note_line (invoice_line_id);

CREATE SEQUENCE IF NOT EXISTS property.ap_credit_note_seq;
