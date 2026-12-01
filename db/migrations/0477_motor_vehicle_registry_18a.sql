-- =============================================================================
-- 0477: The motor vehicle registry (build 18a, the second of the Norfolk Island
-- build-outs).
--
-- Until now a motor vehicle registration was a generic licence record with a
-- fee: no vehicle, no number plate, no inspection, no owner history. This is
-- the registry.
--
--   mv_vehicle       one vehicle: VIN, make and model, type, its plate, its
--                    registered operator, and its status
--   mv_plate         the council's stock of number plates: in stock, issued
--                    to a vehicle, returned, or cancelled
--   mv_inspection    a roadworthy inspection: passed or failed, the defects,
--                    and how long a pass can be relied on for a registration
--   mv_registration  a period of registration, its fee, and the inspection it
--                    relied on; cancelled early with any refund recorded
--   mv_owner         who has been the registered operator, from and to; a
--                    transfer ends one and starts the next, never an edit
--   mv_fee           the council's fees and rules (by vehicle type and term,
--                    transfer, plate, and how long an inspection is good
--                    for), used only once confirmed
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.mv_vehicle (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vin              text NOT NULL,
  vehicle_type     text NOT NULL,
  make             text NOT NULL,
  model            text,
  year_built       integer,
  colour           text,
  body_type        text,
  gvm_kg           integer,
  plate            text,
  status           text NOT NULL DEFAULT 'unregistered',
  notes            text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mv_vehicle_type_chk CHECK (vehicle_type IN ('car','motorcycle','light_truck','heavy_vehicle','trailer','bus','other')),
  CONSTRAINT mv_vehicle_status_chk CHECK (status IN ('registered','unregistered','suspended','cancelled','written_off')),
  CONSTRAINT mv_vehicle_year_chk CHECK (year_built IS NULL OR year_built BETWEEN 1885 AND 2100),
  CONSTRAINT mv_vehicle_gvm_chk CHECK (gvm_kg IS NULL OR gvm_kg > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mv_vehicle_vin ON property.mv_vehicle (upper(vin));
CREATE UNIQUE INDEX IF NOT EXISTS uq_mv_vehicle_plate ON property.mv_vehicle (upper(plate)) WHERE plate IS NOT NULL;

CREATE TABLE IF NOT EXISTS property.mv_plate (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plate       text NOT NULL,
  kind        text NOT NULL DEFAULT 'standard',
  status      text NOT NULL DEFAULT 'in_stock',
  vehicle_id  uuid REFERENCES property.mv_vehicle(id),
  issued_at   timestamptz,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mv_plate_kind_chk CHECK (kind IN ('standard','personalised','trade','special')),
  CONSTRAINT mv_plate_status_chk CHECK (status IN ('in_stock','issued','returned','cancelled'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mv_plate ON property.mv_plate (upper(plate));

CREATE TABLE IF NOT EXISTS property.mv_owner (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id       uuid NOT NULL REFERENCES property.mv_vehicle(id),
  customer_id      uuid REFERENCES property.customer(id),
  name             text NOT NULL,
  from_date        date NOT NULL DEFAULT current_date,
  to_date          date,
  how              text NOT NULL DEFAULT 'first',
  fee_invoice_id   uuid REFERENCES property.ar_invoice(id),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mv_owner_how_chk CHECK (how IN ('first','transfer','deceased_estate','court_order')),
  CONSTRAINT mv_owner_dates_chk CHECK (to_date IS NULL OR to_date >= from_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mv_owner_current ON property.mv_owner (vehicle_id) WHERE to_date IS NULL;
CREATE INDEX IF NOT EXISTS ix_mv_owner_customer ON property.mv_owner (customer_id) WHERE to_date IS NULL;

CREATE TABLE IF NOT EXISTS property.mv_inspection (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id         uuid NOT NULL REFERENCES property.mv_vehicle(id),
  inspected_on       date NOT NULL,
  inspector          text NOT NULL,
  result             text NOT NULL,
  defects            text,
  odometer_km        integer,
  certificate_number text,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mv_inspection_result_chk CHECK (result IN ('pass','fail')),
  CONSTRAINT mv_inspection_defects_chk CHECK (result = 'pass' OR coalesce(trim(defects), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_mv_inspection_vehicle ON property.mv_inspection (vehicle_id, inspected_on DESC);

CREATE TABLE IF NOT EXISTS property.mv_registration (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id       uuid NOT NULL REFERENCES property.mv_vehicle(id),
  customer_id      uuid REFERENCES property.customer(id),
  period_from      date NOT NULL,
  period_to        date NOT NULL,
  term_months      integer NOT NULL,
  inspection_id    uuid REFERENCES property.mv_inspection(id),
  fee_amount       numeric(12,2) NOT NULL DEFAULT 0,
  fee_invoice_id   uuid REFERENCES property.ar_invoice(id),
  status           text NOT NULL DEFAULT 'current',
  cancelled_on     date,
  refund_amount    numeric(12,2),
  cancel_reason    text,
  renewed_in_app   boolean NOT NULL DEFAULT false,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mv_registration_status_chk CHECK (status IN ('current','expired','cancelled')),
  CONSTRAINT mv_registration_term_chk CHECK (term_months IN (3,6,12)),
  CONSTRAINT mv_registration_dates_chk CHECK (period_to >= period_from)
);
CREATE INDEX IF NOT EXISTS ix_mv_registration_vehicle ON property.mv_registration (vehicle_id, period_to DESC);

CREATE TABLE IF NOT EXISTS property.mv_fee (
  code          text PRIMARY KEY,
  label         text NOT NULL,
  amount        numeric(12,2),
  confirmed_at  timestamptz,
  confirmed_by  uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mv_fee_amount_chk CHECK (amount IS NULL OR amount >= 0)
);
-- One row per vehicle type and term, plus the transfer and plate fees and the
-- inspection rule (the number of days a pass can be relied on, in "amount").
INSERT INTO property.mv_fee (code, label)
SELECT t.code || ':' || m.term, t.label || ', ' || m.term || ' months'
  FROM (VALUES ('car','Car'), ('motorcycle','Motorcycle'), ('light_truck','Light truck'), ('heavy_vehicle','Heavy vehicle'), ('trailer','Trailer'), ('bus','Bus'), ('other','Other vehicle')) t(code, label)
  CROSS JOIN (VALUES ('3'), ('6'), ('12')) m(term)
ON CONFLICT (code) DO NOTHING;
INSERT INTO property.mv_fee (code, label) VALUES
  ('transfer', 'Transfer of registration'), ('plate:standard', 'Standard number plates'), ('plate:personalised', 'Personalised number plates'),
  ('inspection_days', 'Days a passed inspection can be relied on for registration'), ('refund', 'Refund unused full months on cancellation (1 yes, 0 no)')
ON CONFLICT (code) DO NOTHING;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['mv_vehicle','mv_plate','mv_owner','mv_inspection','mv_registration','mv_fee'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

-- The generic "Motor Vehicle Registration" service is replaced by the registry.
UPDATE property.csvc_type SET is_active = false, resident_online = false, updated_at = now()
 WHERE code = 'NIRC-MVREG' AND (is_active OR resident_online);
