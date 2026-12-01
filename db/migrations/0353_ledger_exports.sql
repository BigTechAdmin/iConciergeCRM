-- =============================================================================
-- 0353  GENERAL LEDGER, DEBTOR AND RECEIPT EXPORTS FOR ANOTHER FINANCE SYSTEM
--
-- Requirements list v0.1, Release 1, M03 BR-E04: the status of the general
-- ledger, debtor and receipting (TechnologyOne Enterprise Cashiering) export.
--
-- A council that keeps TechnologyOne (or another system) as its ledger of
-- record needs LGERP's postings, debtors and receipts in that system's import
-- layout. An export profile is that layout: which LGERP field goes in which
-- column, under which heading, in what format. LGERP ships a starting profile
-- for each of the three named for TechnologyOne; its columns must be matched
-- to the council's own TechnologyOne import templates before first use, since
-- each TechnologyOne site configures its own. Every export is logged with its
-- range, row count, totals and a hash of the file, so a re-export can be
-- recognised.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.ledger_export_profile (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  target      text NOT NULL DEFAULT 'technologyone',
  kind        text NOT NULL,
  columns     jsonb NOT NULL,
  delimiter   text NOT NULL DEFAULT ',',
  header_row  boolean NOT NULL DEFAULT true,
  confirmed   boolean NOT NULL DEFAULT false,
  notes       text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_export_code_chk CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  CONSTRAINT ledger_export_kind_chk CHECK (kind IN ('gl', 'debtors', 'receipts')),
  CONSTRAINT ledger_export_delim_chk CHECK (delimiter IN (',', '|', E'\t')),
  CONSTRAINT ledger_export_columns_chk CHECK (jsonb_typeof(columns) = 'array' AND jsonb_array_length(columns) > 0)
);
INSERT INTO property.ledger_export_profile (code, name, kind, columns, notes) VALUES
  ('t1_gl', 'TechnologyOne general ledger journal', 'gl',
   '[{"header":"Ledger","field":"const:GL"},{"header":"Account","field":"account_code"},{"header":"Cost Centre","field":"cost_centre_code"},
     {"header":"Job","field":"job_number"},{"header":"Transaction Date","field":"journal_date","format":"dd/mm/yyyy"},
     {"header":"Period","field":"period_no"},{"header":"Amount","field":"amount"},{"header":"Description","field":"narration"},
     {"header":"Reference","field":"journal_number"},{"header":"Source","field":"source"}]'::jsonb,
   'Starting layout. Match each column to the council''s TechnologyOne journal import template, then mark it confirmed.'),
  ('t1_debtors', 'TechnologyOne debtor master', 'debtors',
   '[{"header":"Debtor Code","field":"debtor_number"},{"header":"Name","field":"name"},{"header":"ABN","field":"abn"},
     {"header":"Email","field":"email"},{"header":"Phone","field":"phone"},{"header":"Address 1","field":"postal_line1"},
     {"header":"Address 2","field":"postal_line2"},{"header":"Suburb","field":"postal_suburb"},{"header":"State","field":"postal_state"},
     {"header":"Postcode","field":"postal_postcode"},{"header":"Terms","field":"terms_days"},{"header":"Balance","field":"balance"}]'::jsonb,
   'Starting layout. Match to the council''s TechnologyOne debtor import template, then mark it confirmed.'),
  ('t1_receipts', 'TechnologyOne Enterprise Cashiering receipts', 'receipts',
   '[{"header":"Receipt Number","field":"council_receipt"},{"header":"Receipt Date","field":"processed_on","format":"dd/mm/yyyy"},
     {"header":"Amount","field":"amount"},{"header":"GST","field":"gst_amount"},{"header":"Tender","field":"method"},
     {"header":"Customer","field":"customer_number"},{"header":"Module","field":"module_code"},{"header":"Description","field":"regarding"},
     {"header":"Bank Reference","field":"bank_receipt"},{"header":"Journal","field":"journal_number"}]'::jsonb,
   'Starting layout. Match to the council''s Enterprise Cashiering import template, then mark it confirmed.')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.ledger_export_run (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile     text NOT NULL REFERENCES property.ledger_export_profile(code) ON DELETE CASCADE,
  date_from   date,
  date_to     date,
  rows        int NOT NULL,
  total       numeric(16,2),
  sha256      text NOT NULL,
  run_by      uuid,
  run_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ledger_export_run ON property.ledger_export_run (profile, run_at DESC);

DROP TRIGGER IF EXISTS trg_audit_ledger_export_profile ON property.ledger_export_profile;
CREATE TRIGGER trg_audit_ledger_export_profile AFTER INSERT OR UPDATE OR DELETE ON property.ledger_export_profile
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('code', '');
DROP TRIGGER IF EXISTS trg_audit_ledger_export_run ON property.ledger_export_run;
CREATE TRIGGER trg_audit_ledger_export_run AFTER INSERT ON property.ledger_export_run
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
