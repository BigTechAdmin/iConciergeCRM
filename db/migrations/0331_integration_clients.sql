-- =============================================================================
-- 0331  INTEGRATION: credentials for council systems, and a reporting source
--
-- Requirements list v0.1, Release 1, M02: WP17.06 and WP17.11 (read, create,
-- update and delete for authorised council applications, without database
-- access), WP17.08 (populating the council's integration database), WP17.01
-- and WP17.18 (Power BI and third-party reporting), WP17.05 (in-house tools).
--
-- 1. INTEGRATION CLIENTS. A council system signs in with a client id and a
--    secret (OAuth 2.0 client credentials) and receives a short-lived bearer
--    token. It acts as a SERVICE ACCOUNT: an ordinary platform.app_user that
--    cannot sign in with a password, holding a role, so its access is the
--    role's permissions and every write it makes is in the audit trail under
--    its own name. The secret is held only as a bcrypt hash and shown once.
--
-- 2. THE REPORTING SCHEMA. Read-only views over the registers and the ledger
--    for Power BI or a council's integration database, built from the
--    catalogue so a view never names a column that does not exist, and never
--    includes one that should not leave the system (bank details, tax file
--    numbers, passwords, secrets, tokens, hardship circumstances, dates of
--    birth). A login role is not created here: lgerp_reporting is a NOLOGIN
--    group, and the council's database administrator gives a login to it.
-- =============================================================================

-- ---- 1. Integration clients ------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.integration_client (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_user_id           uuid NOT NULL UNIQUE REFERENCES platform.app_user(id) ON DELETE CASCADE,
  name                  text NOT NULL,
  client_id             text NOT NULL UNIQUE,
  secret_hash           text NOT NULL,
  secret_hint           text,
  purpose               text,
  rate_limit_per_minute integer NOT NULL DEFAULT 120,
  token_minutes         integer NOT NULL DEFAULT 60,
  created_by            text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  secret_rotated_at     timestamptz,
  revoked_at            timestamptz,
  revoked_by            text,
  CONSTRAINT integration_client_rate_chk  CHECK (rate_limit_per_minute BETWEEN 1 AND 6000),
  CONSTRAINT integration_client_token_chk CHECK (token_minutes BETWEEN 5 AND 1440),
  CONSTRAINT integration_client_id_chk    CHECK (client_id ~ '^lgerp_[a-z0-9]{8,40}$')
);
COMMENT ON TABLE platform.integration_client IS
  'A council system that signs in with OAuth 2.0 client credentials as a service account. The secret is held only as a bcrypt hash.';

/* When each client last asked for a token, kept apart so that every token
   request is not an audit row. */
CREATE TABLE IF NOT EXISTS platform.integration_client_use (
  client_id      uuid PRIMARY KEY REFERENCES platform.integration_client(id) ON DELETE CASCADE,
  last_used_at   timestamptz NOT NULL DEFAULT now(),
  tokens_issued  bigint NOT NULL DEFAULT 0
);

DROP TRIGGER IF EXISTS trg_audit_integration_client ON platform.integration_client;
CREATE TRIGGER trg_audit_integration_client
  AFTER INSERT OR UPDATE OR DELETE ON platform.integration_client
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', 'secret_hash');
ALTER TABLE platform.integration_client ENABLE ALWAYS TRIGGER trg_audit_integration_client;

-- ---- 2. The reporting schema -----------------------------------------------
CREATE SCHEMA IF NOT EXISTS reporting;
COMMENT ON SCHEMA reporting IS
  'Read-only views for Power BI and a council''s integration database. Rebuilt by reporting.rebuild_views(); never written to.';

/* The list of what is published, and the one rule for what never is. */
CREATE TABLE IF NOT EXISTS reporting.catalogue (
  view_name   text PRIMARY KEY,
  source      text NOT NULL,
  description text NOT NULL,
  CONSTRAINT reporting_catalogue_name_chk CHECK (view_name ~ '^[a-z][a-z0-9_]{1,60}$')
);
INSERT INTO reporting.catalogue (view_name, source, description) VALUES
  ('property',                'property.property',               'Properties on the register.'),
  ('parcel',                  'property.parcel',                 'Land parcels (lot and plan).'),
  ('street',                  'property.street',                 'Streets.'),
  ('suburb',                  'property.suburb',                 'Suburbs and localities.'),
  ('rate_assessment',         'property.rate_assessment',        'Rates assessments, with their balances.'),
  ('rate_assessment_property','property.rate_assessment_property','Which properties each assessment covers.'),
  ('assessment_charge',       'property.assessment_charge',      'Charges levied on each assessment.'),
  ('assessment_transaction',  'property.assessment_transaction', 'Every transaction on a rates assessment.'),
  ('assessment_instalment',   'property.assessment_instalment',  'Instalments due on each assessment.'),
  ('rate_receipt',            'property.rate_receipt',           'Rates receipts.'),
  ('levy_run',                'property.levy_run',               'Rates levy runs.'),
  ('financial_year',          'property.financial_year',         'Financial years.'),
  ('gl_period',               'property.gl_period',              'Accounting periods, open and closed.'),
  ('gl_account',              'property.gl_account',             'The chart of accounts.'),
  ('gl_cost_centre',          'property.gl_cost_centre',         'Cost centres and functions.'),
  ('gl_journal',              'property.gl_journal',             'Journals, posted and waiting.'),
  ('gl_entry',                'property.gl_entry',               'Ledger lines.'),
  ('gl_budget',               'property.gl_budget',              'Budgets by account and year.'),
  ('ap_creditor',             'property.ap_creditor',            'Suppliers (without bank details).'),
  ('ap_invoice',              'property.ap_invoice',             'Supplier invoices.'),
  ('ap_payment',              'property.ap_payment',             'Supplier payments.'),
  ('ar_debtor',               'property.ar_debtor',              'Sundry debtors.'),
  ('ar_invoice',              'property.ar_invoice',             'Sundry debtor invoices.'),
  ('ar_transaction',          'property.ar_transaction',         'Sundry debtor transactions.'),
  ('asset',                   'property.asset',                  'Assets on the register.'),
  ('asset_class',             'property.asset_class',            'Asset classes.'),
  ('purchase_requisition',    'property.purchase_requisition',   'Purchase requisitions.'),
  ('purchase_order',          'property.purchase_order',         'Purchase orders.'),
  ('job',                     'property.job',                    'Jobs and works.'),
  ('service_request',         'property.service_request',        'Service requests and their status.'),
  ('org_unit',                'property.org_unit',               'The organisation structure.'),
  ('position',                'property.position',               'Positions, FTE and funding.')
ON CONFLICT (view_name) DO NOTHING;

/* Never published, whatever table it is on. Matched against column names. */
CREATE OR REPLACE FUNCTION reporting.excluded(col text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT col ~* '(bsb|bank_|account_number|account_no$|tfn|tax_file|password|secret|token|api_key|mfa|hardship|date_of_birth|dob$|medical|card_number|centrelink|pension_number|concession_number|signature)'
$$;

/* Build (or rebuild) every view in the catalogue from what each table holds
   today. A table that is missing is skipped and reported. */
CREATE OR REPLACE FUNCTION reporting.rebuild_views() RETURNS TABLE (view_name text, columns integer, skipped text)
LANGUAGE plpgsql AS $$
DECLARE
  r record; cols text; n int;
BEGIN
  FOR r IN SELECT c.view_name, c.source FROM reporting.catalogue c ORDER BY c.view_name LOOP
    IF to_regclass(r.source) IS NULL THEN
      view_name := r.view_name; columns := 0; skipped := 'source table does not exist'; RETURN NEXT; CONTINUE;
    END IF;
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum), count(*)
      INTO cols, n
      FROM pg_attribute a
     WHERE a.attrelid = r.source::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND NOT reporting.excluded(a.attname);
    EXECUTE format('DROP VIEW IF EXISTS reporting.%I', r.view_name);
    EXECUTE format('CREATE VIEW reporting.%I AS SELECT %s FROM %s', r.view_name, cols, r.source);
    EXECUTE format('COMMENT ON VIEW reporting.%I IS %L', r.view_name,
      (SELECT description FROM reporting.catalogue WHERE catalogue.view_name = r.view_name));
    view_name := r.view_name; columns := n; skipped := NULL; RETURN NEXT;
  END LOOP;
END $$;

SELECT * FROM reporting.rebuild_views();

/* The group a council's reporting login is made a member of. Creating a role
   needs a privilege a hardened install may not grant the migration, so it is
   attempted and, failing that, said and skipped. */
DO $$
BEGIN
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lgerp_reporting') THEN
      CREATE ROLE lgerp_reporting NOLOGIN;
    END IF;
    GRANT USAGE ON SCHEMA reporting TO lgerp_reporting;
    GRANT SELECT ON ALL TABLES IN SCHEMA reporting TO lgerp_reporting;
    ALTER DEFAULT PRIVILEGES IN SCHEMA reporting GRANT SELECT ON TABLES TO lgerp_reporting;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'The lgerp_reporting group could not be set up by this connection (%). A database administrator can run the grants in docs/lgerp-open-to-council-systems.md.', SQLERRM;
  END;
END $$;
