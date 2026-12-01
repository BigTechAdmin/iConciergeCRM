/* =============================================================================
 * 0382 THE PROCUREMENT LIFECYCLE (M09 WP05.04, WP05.05, WP05.12 to WP05.14,
 * WP05.22, WP05.25 to WP05.30)
 *
 * QUOTE BANDS. How many quotes the council's purchasing policy asks for at
 * each value, and when a tender is required. Seeded with the Western
 * Australian bands (a tender at $250,000 and over under the Local Government
 * (Functions and General) Regulations 1996 r.11) and a typical policy below
 * that, as a proposal for the council to confirm against its own policy.
 *
 * REQUESTS FOR QUOTE. The quotes and tenders register already holds an RFQ
 * (method 'quote'); it gains the items asked for, the evaluation criteria and
 * their weights, the suppliers invited (by hand or from a panel) with when
 * each was sent, each response's price per item and scores, and the order it
 * was turned into.
 *
 * PANELS. A pre-qualified panel for a service type, its term and members.
 *
 * MATCHING. One invoice against lines of several orders, and an authorised
 * correction of the account or GST carried from the order, kept with who made
 * it and why.
 *
 * CONFLICT OF INTEREST. A declaration by the officer raising an order.
 *
 * CONTRACT KPIs. Measures a council sets for one contract, and the result for
 * each period.
 *
 * CLAIMS. An approved expense claim paid through accounts payable, once.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.procurement_quote_band (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_value    numeric(14,2) NOT NULL DEFAULT 0,
  min_quotes    int NOT NULL DEFAULT 1 CHECK (min_quotes >= 0),
  written       boolean NOT NULL DEFAULT true,
  tender        boolean NOT NULL DEFAULT false,
  description   text NOT NULL,
  UNIQUE (from_value)
);
INSERT INTO property.procurement_quote_band (from_value, min_quotes, written, tender, description) VALUES
  (0, 1, false, false, 'Up to $5,000: one quote, verbal or written'),
  (5000, 2, true, false, '$5,000 to $49,999: two written quotes'),
  (50000, 3, true, false, '$50,000 to $249,999: three written quotes'),
  (250000, 0, true, true, '$250,000 and over: public tender (F&G Regulations r.11)')
ON CONFLICT (from_value) DO NOTHING;

ALTER TABLE property.procurement_tender ADD COLUMN IF NOT EXISTS lines jsonb NOT NULL DEFAULT '[]';
ALTER TABLE property.procurement_tender ADD COLUMN IF NOT EXISTS criteria jsonb NOT NULL DEFAULT '[]';
ALTER TABLE property.procurement_tender ADD COLUMN IF NOT EXISTS panel_id uuid;
ALTER TABLE property.procurement_tender ADD COLUMN IF NOT EXISTS po_id uuid;
ALTER TABLE property.procurement_tender ADD COLUMN IF NOT EXISTS job_id uuid;
ALTER TABLE property.procurement_tender ADD COLUMN IF NOT EXISTS min_quotes int;
ALTER TABLE property.procurement_tender_response ADD COLUMN IF NOT EXISTS line_prices jsonb NOT NULL DEFAULT '[]';
ALTER TABLE property.procurement_tender_response ADD COLUMN IF NOT EXISTS scores jsonb NOT NULL DEFAULT '{}';
ALTER TABLE property.procurement_tender_response ADD COLUMN IF NOT EXISTS weighted_score numeric(7,3);
ALTER TABLE property.procurement_tender_response ADD COLUMN IF NOT EXISTS conforming boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS property.procurement_tender_invite (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id    uuid NOT NULL REFERENCES property.procurement_tender(id) ON DELETE CASCADE,
  creditor_id  uuid NOT NULL REFERENCES property.ap_creditor(id),
  email        text,
  sent_at      timestamptz,
  invited_by   uuid,
  invited_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tender_id, creditor_id)
);

CREATE TABLE IF NOT EXISTS property.procurement_panel (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  service_type  text NOT NULL,
  starts_on     date,
  ends_on       date,
  reference     text,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.procurement_panel_member (
  panel_id     uuid NOT NULL REFERENCES property.procurement_panel(id) ON DELETE CASCADE,
  creditor_id  uuid NOT NULL REFERENCES property.ap_creditor(id),
  added_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (panel_id, creditor_id)
);

CREATE TABLE IF NOT EXISTS property.ap_match_override (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id    uuid REFERENCES property.ap_invoice(id) ON DELETE CASCADE,
  po_line_id    uuid,
  field         text NOT NULL,
  from_value    text,
  to_value      text,
  reason        text NOT NULL,
  changed_by    uuid,
  changed_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE property.purchase_order ADD COLUMN IF NOT EXISTS coi_declared boolean;
ALTER TABLE property.purchase_order ADD COLUMN IF NOT EXISTS coi_has_conflict boolean;
ALTER TABLE property.purchase_order ADD COLUMN IF NOT EXISTS coi_details text;
ALTER TABLE property.purchase_order ADD COLUMN IF NOT EXISTS coi_declared_by uuid;
ALTER TABLE property.purchase_order ADD COLUMN IF NOT EXISTS coi_declared_at timestamptz;
ALTER TABLE property.purchase_order ADD COLUMN IF NOT EXISTS tender_id uuid;
ALTER TABLE property.purchase_order ADD COLUMN IF NOT EXISTS engagement_override_reason text;
ALTER TABLE property.procurement_settings ADD COLUMN IF NOT EXISTS require_coi boolean NOT NULL DEFAULT false;
ALTER TABLE property.purchase_order_line ADD COLUMN IF NOT EXISTS plant_id uuid;

CREATE TABLE IF NOT EXISTS property.contract_kpi (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id  uuid NOT NULL REFERENCES property.procurement_contract(id) ON DELETE CASCADE,
  name         text NOT NULL,
  target       numeric(14,3) NOT NULL,
  unit         text,
  higher_is_better boolean NOT NULL DEFAULT true,
  weight       numeric(6,2) NOT NULL DEFAULT 1,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.contract_kpi_result (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kpi_id       uuid NOT NULL REFERENCES property.contract_kpi(id) ON DELETE CASCADE,
  period       text NOT NULL,
  actual       numeric(14,3) NOT NULL,
  met          boolean NOT NULL,
  note         text,
  recorded_by  uuid,
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kpi_id, period)
);

ALTER TABLE property.ap_invoice ADD COLUMN IF NOT EXISTS hr_submission_id uuid UNIQUE;

DROP TRIGGER IF EXISTS trg_audit_ap_match_override ON property.ap_match_override;
CREATE TRIGGER trg_audit_ap_match_override AFTER INSERT OR UPDATE OR DELETE ON property.ap_match_override FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_procurement_quote_band ON property.procurement_quote_band;
CREATE TRIGGER trg_audit_procurement_quote_band AFTER INSERT OR UPDATE OR DELETE ON property.procurement_quote_band FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_kpi_result ON property.contract_kpi_result;
CREATE TRIGGER trg_audit_contract_kpi_result AFTER INSERT OR UPDATE OR DELETE ON property.contract_kpi_result FOR EACH ROW EXECUTE FUNCTION audit.log_change();
