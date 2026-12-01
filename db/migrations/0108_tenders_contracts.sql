-- =============================================================================
-- 0108_tenders_contracts.sql — tendering/quotations and the statutory contracts
-- register (LG Act 1993 s55: tendering required for contracts at or above the
-- prescribed amount, currently $250,000; GIPA s.27E requires publishing a
-- contracts register for contracts ≥ $150,000). A tender captures the sourcing
-- method, invited/received responses and the award, which creates a contract in
-- the register. Idempotent.
-- =============================================================================

ALTER TABLE property.procurement_settings
  ADD COLUMN IF NOT EXISTS tender_threshold numeric NOT NULL DEFAULT 250000,   -- s55 tendering threshold
  ADD COLUMN IF NOT EXISTS gipa_threshold   numeric NOT NULL DEFAULT 150000;    -- GIPA publish threshold

CREATE TABLE IF NOT EXISTS property.procurement_tender (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_number       text UNIQUE,
  title               text NOT NULL,
  category            text,
  method              text NOT NULL DEFAULT 'quote',   -- quote|selective_tender|open_tender|expression_of_interest
  estimated_value     numeric NOT NULL DEFAULT 0,
  status              text NOT NULL DEFAULT 'draft',    -- draft|invited|evaluating|awarded|declined|cancelled
  close_date          date,
  s55_required        boolean NOT NULL DEFAULT false,   -- estimated value ≥ tender threshold
  compliant           boolean NOT NULL DEFAULT true,    -- method satisfies s55 for the value
  awarded_creditor_id uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL,
  awarded_value       numeric,
  contract_id         uuid,
  notes               text,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_proc_tender_status ON property.procurement_tender (status);

CREATE TABLE IF NOT EXISTS property.procurement_tender_response (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id      uuid NOT NULL REFERENCES property.procurement_tender(id) ON DELETE CASCADE,
  creditor_id    uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL,
  supplier_name  text NOT NULL,
  amount         numeric NOT NULL DEFAULT 0,
  submitted_date date,
  is_recommended boolean NOT NULL DEFAULT false,
  notes          text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_proc_tender_response_tender ON property.procurement_tender_response (tender_id);

CREATE TABLE IF NOT EXISTS property.procurement_contract (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_number       text UNIQUE,
  tender_id             uuid REFERENCES property.procurement_tender(id) ON DELETE SET NULL,
  title                 text NOT NULL,
  category              text,
  contractor_creditor_id uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL,
  contractor_name       text,
  value                 numeric NOT NULL DEFAULT 0,
  start_date            date,
  end_date              date,
  status                text NOT NULL DEFAULT 'active',  -- active|expired|completed|terminated
  gipa_publishable      boolean NOT NULL DEFAULT false,  -- value ≥ GIPA threshold → publish on the register
  awarded_date          date,
  description           text,
  notes                 text,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_proc_contract_status ON property.procurement_contract (status);
CREATE INDEX IF NOT EXISTS idx_proc_contract_contractor ON property.procurement_contract (contractor_creditor_id);

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('TENDER_NUMBER',   'Tender number',   'T',  1, 4),
  ('CONTRACT_NUMBER', 'Contract number', 'C',  1, 4)
ON CONFLICT (code) DO NOTHING;
