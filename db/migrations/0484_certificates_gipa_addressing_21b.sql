-- =============================================================================
-- 0484: Certificates and property information from the app, information
-- access (GIPA), and street addressing (build 21b).
--
--   info_rule              the council's fees, periods and charges for these,
--                          confirmed before use
--   certificate_order_type which certificates a resident may order in the app
--                          for their own property, and whether one is issued
--                          by itself as soon as it is paid (a rates certificate
--                          is data the council already holds) or checked by an
--                          officer first
--   certificate_order      a resident's order: the property, the certificate,
--                          the invoice for the fee, and the certificate once
--                          issued; also map and aerial photo extracts, which an
--                          officer prepares and sends
--   gipa_application       an access application under the Government
--                          Information (Public Access) Act 2009: informal,
--                          formal, or an internal review of a formal decision,
--                          with its due date in working days
--   address_request        numbering new dwellings, or changing a property's
--                          number or address, allocated by an officer
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.info_rule (
  code          text PRIMARY KEY,
  label         text NOT NULL,
  amount        numeric(12,2),
  confirmed_at  timestamptz,
  confirmed_by  uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT info_rule_amount_chk CHECK (amount IS NULL OR amount >= 0)
);
INSERT INTO property.info_rule (code, label) VALUES
  ('gipa_formal_fee', 'GIPA formal access application fee'),
  ('gipa_review_fee', 'GIPA internal review fee'),
  ('gipa_hourly_charge', 'GIPA processing charge per hour'),
  ('gipa_formal_days', 'Working days to decide a formal access application'),
  ('gipa_review_days', 'Working days to decide an internal review'),
  ('gipa_review_lodge_days', 'Working days after a decision to ask for an internal review'),
  ('map_extract_fee', 'Map or aerial photo extract'),
  ('numbering_fee', 'Street numbering or address change application')
ON CONFLICT (code) DO NOTHING;

-- ---- Certificates ordered in the app --------------------------------------------
CREATE TABLE IF NOT EXISTS property.certificate_order_type (
  type_code          text PRIMARY KEY,
  resident_orderable boolean NOT NULL DEFAULT false,
  auto_issue         boolean NOT NULL DEFAULT false,
  note               text,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.certificate_order_type (type_code, auto_issue, note) VALUES
  ('S603', true, 'Rates and charges owing: issued from the rates ledger as soon as it is paid.'),
  ('S10_7_2', false, 'Planning certificate. Many councils issue these through the NSW Planning Portal instead.'),
  ('S10_7_2_5', false, 'Planning certificate with advice. Many councils issue these through the NSW Planning Portal instead.'),
  ('S735A', false, 'Outstanding notices and orders under the Local Government Act.'),
  ('S121ZP', false, 'Outstanding notices and orders under the Environmental Planning and Assessment Act.')
ON CONFLICT (type_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.certificate_order (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number     text NOT NULL UNIQUE,
  kind             text NOT NULL DEFAULT 'certificate',
  type_code        text,
  property_id      uuid NOT NULL REFERENCES property.property(id),
  customer_id      uuid REFERENCES property.customer(id),
  purpose          text,
  extract_detail   text,
  fee              numeric(12,2) NOT NULL DEFAULT 0,
  invoice_id       uuid REFERENCES property.ar_invoice(id),
  certificate_id   uuid REFERENCES property.certificate(id),
  status           text NOT NULL DEFAULT 'awaiting_payment',
  status_note      text,
  ordered_in_app   boolean NOT NULL DEFAULT false,
  done_by          uuid,
  done_at          timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT certificate_order_kind_chk CHECK (kind IN ('certificate','map_extract')),
  CONSTRAINT certificate_order_type_chk CHECK (kind <> 'certificate' OR type_code IS NOT NULL),
  CONSTRAINT certificate_order_status_chk CHECK (status IN ('awaiting_payment','ready','issued','sent','cancelled')),
  CONSTRAINT certificate_order_cancel_chk CHECK (status <> 'cancelled' OR coalesce(trim(status_note), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_certificate_order_customer ON property.certificate_order (customer_id);

-- ---- Information access (GIPA) -------------------------------------------------
CREATE TABLE IF NOT EXISTS property.gipa_application (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_number text NOT NULL UNIQUE,
  kind               text NOT NULL,
  review_of          uuid REFERENCES property.gipa_application(id),
  customer_id        uuid REFERENCES property.customer(id),
  applicant_name     text NOT NULL,
  information_sought text NOT NULL,
  about_self         boolean NOT NULL DEFAULT false,
  preferred_format   text,
  lodged_on          date NOT NULL DEFAULT current_date,
  due_on             date,
  extended_to        date,
  extension_reason   text,
  status             text NOT NULL DEFAULT 'lodged',
  decision           text,
  decision_note      text,
  decided_on         date,
  decided_by         uuid,
  processing_hours   numeric(6,2),
  processing_charge  numeric(12,2),
  disclosure_log     boolean NOT NULL DEFAULT false,
  fee_invoice_id     uuid REFERENCES property.ar_invoice(id),
  lodged_in_app      boolean NOT NULL DEFAULT false,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gipa_kind_chk CHECK (kind IN ('informal','formal','internal_review')),
  CONSTRAINT gipa_review_chk CHECK ((kind = 'internal_review') = (review_of IS NOT NULL)),
  CONSTRAINT gipa_status_chk CHECK (status IN ('lodged','consulting','decided','withdrawn','invalid')),
  CONSTRAINT gipa_decision_chk CHECK (decision IS NULL OR decision IN ('released_full','released_part','refused','not_held','already_available','refused_to_deal','upheld','varied','overturned')),
  CONSTRAINT gipa_decided_chk CHECK (status <> 'decided' OR (decision IS NOT NULL AND coalesce(trim(decision_note), '') <> '')),
  CONSTRAINT gipa_invalid_chk CHECK (status <> 'invalid' OR coalesce(trim(decision_note), '') <> ''),
  CONSTRAINT gipa_extension_chk CHECK (extended_to IS NULL OR coalesce(trim(extension_reason), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_gipa_customer ON property.gipa_application (customer_id);

-- ---- Street numbering and addressing -------------------------------------------
CREATE TABLE IF NOT EXISTS property.address_request (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number   text NOT NULL UNIQUE,
  kind             text NOT NULL,
  property_id      uuid REFERENCES property.property(id),
  customer_id      uuid REFERENCES property.customer(id),
  applicant_name   text NOT NULL,
  consent_number   text,
  dwellings        int,
  proposed         text,
  reason           text NOT NULL,
  status           text NOT NULL DEFAULT 'lodged',
  allocated        text,
  decision_note    text,
  decided_by       uuid,
  decided_on       date,
  fee_invoice_id   uuid REFERENCES property.ar_invoice(id),
  lodged_in_app    boolean NOT NULL DEFAULT false,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT address_request_kind_chk CHECK (kind IN ('new_dwellings','change_number','change_address')),
  CONSTRAINT address_request_dwellings_chk CHECK (kind <> 'new_dwellings' OR (dwellings IS NOT NULL AND dwellings BETWEEN 1 AND 500)),
  CONSTRAINT address_request_status_chk CHECK (status IN ('lodged','allocated','refused','withdrawn')),
  CONSTRAINT address_request_allocated_chk CHECK (status <> 'allocated' OR coalesce(trim(allocated), '') <> ''),
  CONSTRAINT address_request_refused_chk CHECK (status <> 'refused' OR coalesce(trim(decision_note), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_address_request_customer ON property.address_request (customer_id);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['info_rule','certificate_order_type','certificate_order','gipa_application','address_request'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('CERT_ORDER', 'Certificate order number', 'CO', 1, 6),
  ('GIPA_NUMBER', 'Information access application number', 'GIPA', 1, 5),
  ('ADDRESS_REQUEST', 'Street numbering request number', 'AN', 1, 6)
ON CONFLICT (code) DO NOTHING;
