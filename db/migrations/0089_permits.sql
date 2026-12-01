-- =============================================================================
-- 0089_permits.sql  —  Permits & Approvals module.
--
-- A single register for EVERY permit / approval a NSW council issues: roads &
-- public-land permits, health & food, environment, animals, parking, events,
-- s68 Local Government Act approvals, signage, water & plumbing, cemetery and
-- trade permits. Each permit type is configurable; permits carry a lifecycle
-- (draft → lodged → under review → approved → issued/active → expired/cancelled/
-- refused), fees (receipted through the unified Payments register), conditions,
-- inspections and configurable CUSTOM FIELDS. Idempotent.
-- =============================================================================

-- --- Permit types (configurable reference data) ------------------------------
CREATE TABLE IF NOT EXISTS property.permit_type (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                text UNIQUE NOT NULL,
  name                text NOT NULL,
  category            text NOT NULL,                    -- roads | health | environment | animals | parking | events | building | signage | water | cemetery | trade
  description         text,
  default_fee         numeric NOT NULL DEFAULT 0,
  term_months         int,                              -- default validity (months); NULL = no expiry
  requires_inspection boolean NOT NULL DEFAULT false,
  requires_property   boolean NOT NULL DEFAULT false,   -- must a property be linked?
  statutory_reference text,                             -- e.g. 's68 LGA 1993', 'Food Act 2003'
  is_active           boolean NOT NULL DEFAULT true,
  sort_order          int NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- --- Permits ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.permit (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_number         text UNIQUE,
  permit_type_id        uuid NOT NULL REFERENCES property.permit_type(id),
  status                text NOT NULL DEFAULT 'draft',  -- draft|lodged|under_review|approved|issued|active|expired|cancelled|refused
  applicant_customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  applicant_name        text,
  property_id           uuid REFERENCES property.property(id) ON DELETE SET NULL,
  location              text,                            -- free-text location (road/footpath permits not tied to a property)
  description           text,
  lodged_date           date,
  decision_date         date,
  issued_date           date,
  start_date            date,
  expiry_date           date,
  refused_reason        text,
  fee_total             numeric NOT NULL DEFAULT 0,
  holder_reference      text,                            -- external / licence reference
  custom_data           jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes                 text,
  created_by            uuid,
  updated_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT permit_status_chk CHECK (status IN ('draft','lodged','under_review','approved','issued','active','expired','cancelled','refused'))
);
CREATE INDEX IF NOT EXISTS idx_permit_type   ON property.permit (permit_type_id);
CREATE INDEX IF NOT EXISTS idx_permit_status ON property.permit (status);
CREATE INDEX IF NOT EXISTS idx_permit_prop   ON property.permit (property_id);
CREATE INDEX IF NOT EXISTS idx_permit_cust   ON property.permit (applicant_customer_id);
CREATE INDEX IF NOT EXISTS idx_permit_expiry ON property.permit (expiry_date);

CREATE TABLE IF NOT EXISTS property.permit_condition (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_id        uuid NOT NULL REFERENCES property.permit(id) ON DELETE CASCADE,
  condition_number int,
  text             text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_permit_condition ON property.permit_condition (permit_id);

CREATE TABLE IF NOT EXISTS property.permit_inspection (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_id        uuid NOT NULL REFERENCES property.permit(id) ON DELETE CASCADE,
  inspection_type  text,
  scheduled_date   date,
  completed_date   date,
  outcome          text,                                -- pass | fail | pass_with_conditions | not_required
  officer_name     text,
  notes            text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_permit_inspection ON property.permit_inspection (permit_id);

CREATE TABLE IF NOT EXISTS property.permit_fee (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_id              uuid NOT NULL REFERENCES property.permit(id) ON DELETE CASCADE,
  description            text NOT NULL,
  amount                 numeric NOT NULL DEFAULT 0,
  is_paid                boolean NOT NULL DEFAULT false,
  paid_date              date,
  payment_transaction_id uuid REFERENCES property.payment_transaction(id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_permit_fee ON property.permit_fee (permit_id);

-- --- Permit number sequence --------------------------------------------------
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('PERMIT_NUMBER', 'Permit Number', 'PMT', 1, 5)
ON CONFLICT (code) DO NOTHING;

-- --- Register the permit entity for the custom-fields engine ------------------
INSERT INTO meta.entity_definition (code, name, plural_name, schema_name, table_name, custom_data_column, is_custom)
VALUES ('permit', 'Permit', 'Permits', 'property', 'permit', 'custom_data', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, is_custom, is_system, is_calculated, form_label, query_label, field_group, display_order, hint_text)
SELECT e.id, 'insurance_expiry', 'date', 'jsonb', true, false, false, 'Public liability expiry', 'Public liability expiry', 'Additional Information', 100, 'Example custom field — edit or remove under Configure Fields.'
FROM meta.entity_definition e WHERE e.code='permit'
ON CONFLICT (entity_id, code) DO NOTHING;

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, is_custom, is_system, is_calculated, form_label, query_label, field_group, display_order, hint_text)
SELECT e.id, 'risk_rating', 'string', 'jsonb', true, false, false, 'Risk rating', 'Risk rating', 'Additional Information', 110, 'Example custom field — edit or remove under Configure Fields.'
FROM meta.entity_definition e WHERE e.code='permit'
ON CONFLICT (entity_id, code) DO NOTHING;

-- --- Role grants -------------------------------------------------------------
UPDATE platform.app_role SET permissions = permissions || ARRAY['permits.view','permits.edit']
  WHERE code = 'records_officer' AND NOT ('permits.view' = ANY(permissions));
UPDATE platform.app_role SET permissions = array_append(permissions, 'permits.view')
  WHERE code IN ('rates_officer','finance_officer','read_only') AND NOT ('permits.view' = ANY(permissions)) AND NOT ('*' = ANY(permissions));

-- --- Timestamp triggers ------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['permit_type','permit','permit_fee'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_ts ON property.%s', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_ts BEFORE INSERT OR UPDATE ON property.%s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t, t);
  END LOOP;
END $$;
