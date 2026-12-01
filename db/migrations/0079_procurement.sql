-- =============================================================================
-- 0079_procurement.sql  —  Procurement & Purchasing.
--
-- The spend-control chain a council ERP runs:
--   Requisition  →  Purchase Order  →  Goods/Services Receipt  →  3-way match
--   →  AP bill  →  payment,
-- with GL COMMITMENT accounting: an approved PO reserves budget (a gl_commitment
-- per line) so the money shows as "committed / unavailable" immediately, and the
-- commitment is liquidated as the matched invoice posts the real expense. Reuses
-- the existing gl_commitment table (budget-vs-actual already subtracts open
-- commitments) and the existing AP bill posting.
-- =============================================================================

-- --- Settings (singleton) ----------------------------------------------------
CREATE TABLE IF NOT EXISTS property.procurement_settings (
  id                     int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  requisition_required_over numeric NOT NULL DEFAULT 5000,   -- a PO above this must come from an approved requisition
  dual_approval_over     numeric NOT NULL DEFAULT 50000,     -- a PO above this needs a SECOND, different approver
  match_tolerance_percent numeric NOT NULL DEFAULT 5,        -- invoice price may exceed the PO price by up to this %
  default_terms_days     int NOT NULL DEFAULT 30,
  block_over_budget      boolean NOT NULL DEFAULT false,     -- if true, approving a PO that exceeds available budget is blocked
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.procurement_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- --- Requisitions ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.purchase_requisition (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  req_number       text UNIQUE NOT NULL,
  title            text,
  requested_by     uuid REFERENCES platform.app_user(id),
  requested_name   text,
  cost_centre_id   uuid REFERENCES property.gl_cost_centre(id),
  department       text,
  status           text NOT NULL DEFAULT 'draft',   -- draft|submitted|approved|rejected|converted|cancelled
  required_date    date,
  justification    text,
  suggested_creditor_id uuid REFERENCES property.ap_creditor(id),
  estimated_total  numeric NOT NULL DEFAULT 0,
  approved_by      uuid REFERENCES platform.app_user(id),
  approved_at      timestamptz,
  rejected_reason  text,
  converted_po_id  uuid,
  notes            text,
  created_by       uuid,
  updated_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.purchase_requisition_line (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requisition_id   uuid NOT NULL REFERENCES property.purchase_requisition(id) ON DELETE CASCADE,
  line_no          int NOT NULL DEFAULT 1,
  description      text NOT NULL,
  quantity         numeric NOT NULL DEFAULT 1,
  unit             text,
  unit_price       numeric NOT NULL DEFAULT 0,
  account_id       uuid REFERENCES property.gl_account(id),
  cost_centre_id   uuid REFERENCES property.gl_cost_centre(id),
  taxable          boolean NOT NULL DEFAULT true,
  line_total       numeric NOT NULL DEFAULT 0,
  notes            text
);
CREATE INDEX IF NOT EXISTS idx_req_line_req ON property.purchase_requisition_line (requisition_id);

-- --- Purchase orders ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.purchase_order (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  po_number           text UNIQUE NOT NULL,
  creditor_id         uuid NOT NULL REFERENCES property.ap_creditor(id),
  requisition_id      uuid REFERENCES property.purchase_requisition(id),
  status              text NOT NULL DEFAULT 'draft',
    -- draft | pending_second | approved | sent | part_received | received | part_invoiced | invoiced | closed | cancelled
  order_date          date NOT NULL DEFAULT current_date,
  required_date       date,
  financial_year_id   uuid REFERENCES property.financial_year(id),
  delivery_to         text,
  delivery_instructions text,
  terms_days          int NOT NULL DEFAULT 30,
  subtotal            numeric NOT NULL DEFAULT 0,
  gst                 numeric NOT NULL DEFAULT 0,
  total               numeric NOT NULL DEFAULT 0,
  first_approved_by   uuid REFERENCES platform.app_user(id),
  first_approved_at   timestamptz,
  second_approved_by  uuid REFERENCES platform.app_user(id),
  second_approved_at  timestamptz,
  sent_at             timestamptz,
  closed_at           timestamptz,
  carried_forward     boolean NOT NULL DEFAULT false,
  cancelled_reason    text,
  notes               text,
  created_by          uuid,
  updated_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_po_creditor ON property.purchase_order (creditor_id);
CREATE INDEX IF NOT EXISTS idx_po_status ON property.purchase_order (status);
CREATE INDEX IF NOT EXISTS idx_po_year ON property.purchase_order (financial_year_id);

CREATE TABLE IF NOT EXISTS property.purchase_order_line (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  po_id              uuid NOT NULL REFERENCES property.purchase_order(id) ON DELETE CASCADE,
  line_no            int NOT NULL DEFAULT 1,
  description        text NOT NULL,
  quantity           numeric NOT NULL DEFAULT 1,
  unit               text,
  unit_price         numeric NOT NULL DEFAULT 0,
  account_id         uuid REFERENCES property.gl_account(id),
  cost_centre_id     uuid REFERENCES property.gl_cost_centre(id),
  taxable            boolean NOT NULL DEFAULT true,
  line_total         numeric NOT NULL DEFAULT 0,        -- net (ex-GST)
  quantity_received  numeric NOT NULL DEFAULT 0,
  quantity_invoiced  numeric NOT NULL DEFAULT 0,
  commitment_id      uuid REFERENCES property.gl_commitment(id),
  is_closed          boolean NOT NULL DEFAULT false,
  notes              text
);
CREATE INDEX IF NOT EXISTS idx_po_line_po ON property.purchase_order_line (po_id);

-- --- Goods / services receipts (GRN) -----------------------------------------
CREATE TABLE IF NOT EXISTS property.goods_receipt (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grn_number    text UNIQUE NOT NULL,
  po_id         uuid NOT NULL REFERENCES property.purchase_order(id) ON DELETE CASCADE,
  received_date date NOT NULL DEFAULT current_date,
  received_by   uuid REFERENCES platform.app_user(id),
  received_name text,
  docket_ref    text,
  status        text NOT NULL DEFAULT 'recorded',   -- recorded | reversed
  notes         text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_grn_po ON property.goods_receipt (po_id);
CREATE TABLE IF NOT EXISTS property.goods_receipt_line (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grn_id       uuid NOT NULL REFERENCES property.goods_receipt(id) ON DELETE CASCADE,
  po_line_id   uuid NOT NULL REFERENCES property.purchase_order_line(id),
  quantity     numeric NOT NULL DEFAULT 0,
  notes        text
);
CREATE INDEX IF NOT EXISTS idx_grn_line_grn ON property.goods_receipt_line (grn_id);

-- --- Links onto existing finance tables --------------------------------------
ALTER TABLE property.gl_commitment
  ADD COLUMN IF NOT EXISTS purchase_order_id      uuid,
  ADD COLUMN IF NOT EXISTS purchase_order_line_id uuid,
  ADD COLUMN IF NOT EXISTS original_amount        numeric;
ALTER TABLE property.ap_invoice
  ADD COLUMN IF NOT EXISTS purchase_order_id uuid;

-- --- Sequences ---------------------------------------------------------------
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('REQUISITION_NUMBER',   'Purchase Requisition Number', 'REQ', 1, 5),
  ('PURCHASE_ORDER_NUMBER','Purchase Order Number',       'PO',  1, 6),
  ('GOODS_RECEIPT_NUMBER', 'Goods Receipt Number',        'GRN', 1, 5)
ON CONFLICT (code) DO NOTHING;

-- --- Timestamp triggers ------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['procurement_settings','purchase_requisition','purchase_order','goods_receipt'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
END $$;

-- --- Permissions -------------------------------------------------------------
-- Administrator ('*') already covers procurement. Grant the finance officer the
-- day-to-day procurement role (raise requisitions/POs, receipt, match, approve).
UPDATE platform.app_role SET permissions = permissions || ARRAY['procurement.view','procurement.edit','procurement.approve']
  WHERE code = 'finance_officer' AND NOT ('procurement.view' = ANY(permissions));
UPDATE platform.app_role SET permissions = array_append(permissions, 'procurement.view')
  WHERE code IN ('records_officer','read_only') AND NOT ('procurement.view' = ANY(permissions)) AND NOT ('*' = ANY(permissions));
