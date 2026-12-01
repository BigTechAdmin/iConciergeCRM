-- =============================================================================
-- 0479: Business names and liquor licences (build 19a, the fourth of the
-- Norfolk Island build-outs).
--
-- Until now a business name registration and a liquor licence were generic
-- licence records with a fee. These are the registers.
--
--   biz_name            a registered business name: its number, the name, the
--                       kind of entity, ABN, what it does, its status and the
--                       date it must be renewed by
--   biz_name_holder     who holds the name, from and to; a change of holder
--                       ends one and starts the next
--   liq_licence         a liquor licence: class, premises, licensee, trading
--                       hours, status and expiry
--   liq_nominee         the approved manager (nominee), from and to
--   liq_condition       conditions on the licence, imposed and removed
--   liq_inspection      compliance inspections: compliant or a breach, what was
--                       found, and the date it must be put right by
--   reg_fee             the council's fees and rules for both registers,
--                       confirmed before use
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.biz_name (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reg_number       text NOT NULL UNIQUE,
  name             text NOT NULL,
  name_key         text NOT NULL,
  entity_type      text NOT NULL,
  abn              text,
  activity         text,
  address          text,
  status           text NOT NULL DEFAULT 'pending',
  registered_on    date,
  renew_by         date,
  term_years       int NOT NULL DEFAULT 3,
  applied_in_app   boolean NOT NULL DEFAULT false,
  decision_note    text,
  fee_invoice_id   uuid REFERENCES property.ar_invoice(id),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT biz_name_type_chk CHECK (entity_type IN ('individual','partnership','company','trust','association','other')),
  CONSTRAINT biz_name_status_chk CHECK (status IN ('pending','registered','lapsed','cancelled','refused')),
  CONSTRAINT biz_name_term_chk CHECK (term_years IN (1,3)),
  CONSTRAINT biz_name_abn_chk CHECK (abn IS NULL OR abn ~ '^[0-9]{11}$')
);
-- One live name per key: two businesses cannot hold the same name at once.
CREATE UNIQUE INDEX IF NOT EXISTS uq_biz_name_live ON property.biz_name (name_key) WHERE status IN ('pending','registered');

CREATE TABLE IF NOT EXISTS property.biz_name_holder (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  biz_name_id   uuid NOT NULL REFERENCES property.biz_name(id),
  customer_id   uuid REFERENCES property.customer(id),
  holder_name   text NOT NULL,
  from_date     date NOT NULL DEFAULT current_date,
  to_date       date,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT biz_name_holder_dates_chk CHECK (to_date IS NULL OR to_date >= from_date)
);
CREATE INDEX IF NOT EXISTS ix_biz_name_holder ON property.biz_name_holder (biz_name_id) WHERE to_date IS NULL;
CREATE INDEX IF NOT EXISTS ix_biz_name_holder_customer ON property.biz_name_holder (customer_id) WHERE to_date IS NULL;

CREATE TABLE IF NOT EXISTS property.liq_licence (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  licence_number   text NOT NULL UNIQUE,
  licence_class    text NOT NULL,
  customer_id      uuid REFERENCES property.customer(id),
  licensee_name    text NOT NULL,
  premises         text NOT NULL,
  property_id      uuid REFERENCES property.property(id),
  trading_hours    text,
  status           text NOT NULL DEFAULT 'current',
  status_note      text,
  issued_on        date NOT NULL DEFAULT current_date,
  expires_on       date NOT NULL,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT liq_licence_class_chk CHECK (licence_class IN ('general','on_premises','packaged','club','limited','producer')),
  CONSTRAINT liq_licence_status_chk CHECK (status IN ('current','suspended','cancelled','expired','surrendered')),
  CONSTRAINT liq_licence_dates_chk CHECK (expires_on > issued_on)
);

CREATE TABLE IF NOT EXISTS property.liq_nominee (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  licence_id    uuid NOT NULL REFERENCES property.liq_licence(id),
  customer_id   uuid REFERENCES property.customer(id),
  name          text NOT NULL,
  from_date     date NOT NULL DEFAULT current_date,
  to_date       date,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_liq_nominee_current ON property.liq_nominee (licence_id) WHERE to_date IS NULL;

CREATE TABLE IF NOT EXISTS property.liq_condition (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  licence_id    uuid NOT NULL REFERENCES property.liq_licence(id),
  condition     text NOT NULL,
  imposed_on    date NOT NULL DEFAULT current_date,
  removed_on    date,
  removed_note  text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.liq_inspection (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  licence_id     uuid NOT NULL REFERENCES property.liq_licence(id),
  inspected_on   date NOT NULL,
  inspector      text NOT NULL,
  outcome        text NOT NULL,
  findings       text,
  rectify_by     date,
  rectified_on   date,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT liq_inspection_outcome_chk CHECK (outcome IN ('compliant','breach')),
  CONSTRAINT liq_inspection_breach_chk CHECK (outcome = 'compliant' OR (coalesce(trim(findings), '') <> '' AND rectify_by IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS property.reg_fee (
  code          text PRIMARY KEY,
  label         text NOT NULL,
  amount        numeric(12,2),
  confirmed_at  timestamptz,
  confirmed_by  uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reg_fee_amount_chk CHECK (amount IS NULL OR amount >= 0)
);
INSERT INTO property.reg_fee (code, label) VALUES
  ('bn:1', 'Business name, 1 year'), ('bn:3', 'Business name, 3 years'), ('bn_holder_change', 'Business name, change of holder'),
  ('liq:general', 'Liquor licence, general, 1 year'), ('liq:on_premises', 'Liquor licence, on-premises, 1 year'),
  ('liq:packaged', 'Liquor licence, packaged, 1 year'), ('liq:club', 'Liquor licence, club, 1 year'),
  ('liq:limited', 'Liquor licence, limited, 1 year'), ('liq:producer', 'Liquor licence, producer, 1 year'),
  ('liq_nominee_change', 'Liquor licence, change of nominee'),
  ('liq_breach_blocks_renewal', 'An unrectified breach stops a liquor licence being renewed (1 yes, 0 no)')
ON CONFLICT (code) DO NOTHING;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['biz_name','biz_name_holder','liq_licence','liq_nominee','liq_condition','liq_inspection','reg_fee'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('BN_NUMBER', 'Business name registration number', 'BN', 1, 6),
  ('LIQ_NUMBER', 'Liquor licence number', 'LIQ', 1, 6)
ON CONFLICT (code) DO NOTHING;

UPDATE property.csvc_type SET is_active = false, resident_online = false, updated_at = now()
 WHERE code IN ('NIRC-BUSINESS','NIRC-LIQLIC') AND (is_active OR resident_online);
