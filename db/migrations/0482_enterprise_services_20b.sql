-- =============================================================================
-- 0482: Council enterprise services (build 20b, the last of the Norfolk Island
-- build-outs): ship-to-shore cargo handling (lighterage), airport landing and
-- parking charges, and community radio advertising.
--
--   ent_rate             the council's rates and rules for the three services,
--                        confirmed before use
--   ltr_ship_call        a ship's call: the vessel, the day it is worked, and
--                        whether it is scheduled, being worked or completed
--   ltr_consignment      cargo landed or shipped on a call for a consignee: the
--                        weight and the measurement, the freight tonnes charged
--                        (the greater of the two) and the charge
--   air_movement         an aircraft landing: the registration, the operator,
--                        the maximum take-off weight the landing is charged on,
--                        and the days parked
--   radio_booking        an advertising booking: the advertiser, the script,
--                        the time slot, the spots a day and the dates, approved
--                        or declined, and charged on approval
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.ent_rate (
  code          text PRIMARY KEY,
  label         text NOT NULL,
  amount        numeric(12,2),
  confirmed_at  timestamptz,
  confirmed_by  uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ent_rate_amount_chk CHECK (amount IS NULL OR amount >= 0)
);
INSERT INTO property.ent_rate (code, label) VALUES
  ('ltr_per_ft', 'Lighterage, charge per freight tonne'),
  ('ltr_min', 'Lighterage, minimum charge for a consignment'),
  ('ltr_dg_loading', 'Lighterage, loading on dangerous goods (per cent of the charge)'),
  ('air_per_tonne', 'Airport, landing charge per tonne of maximum take-off weight'),
  ('air_min', 'Airport, minimum landing charge'),
  ('air_park_day', 'Airport, parking charge per day'),
  ('air_free_days', 'Airport, days parked free of charge'),
  ('radio:breakfast', 'Radio, a spot in the breakfast slot'),
  ('radio:daytime', 'Radio, a spot in the daytime slot'),
  ('radio:drive', 'Radio, a spot in the drive slot'),
  ('radio_max_days', 'Radio, longest booking in days')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.ltr_ship_call (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_number   text NOT NULL UNIQUE,
  vessel        text NOT NULL,
  call_date     date NOT NULL,
  landing_place text,
  status        text NOT NULL DEFAULT 'scheduled',
  status_note   text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ltr_call_status_chk CHECK (status IN ('scheduled','working','completed','cancelled'))
);

CREATE TABLE IF NOT EXISTS property.ltr_consignment (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  consignment_number text NOT NULL UNIQUE,
  call_id        uuid NOT NULL REFERENCES property.ltr_ship_call(id),
  direction      text NOT NULL,
  customer_id    uuid REFERENCES property.customer(id),
  consignee_name text NOT NULL,
  description    text NOT NULL,
  tonnes         numeric(10,3) NOT NULL,
  cubic_metres   numeric(10,3) NOT NULL,
  freight_tonnes numeric(10,3) NOT NULL,
  dangerous      boolean NOT NULL DEFAULT false,
  status         text NOT NULL DEFAULT 'booked',
  charge         numeric(12,2),
  invoice_id     uuid REFERENCES property.ar_invoice(id),
  booked_in_app  boolean NOT NULL DEFAULT false,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ltr_cons_direction_chk CHECK (direction IN ('inbound','outbound')),
  CONSTRAINT ltr_cons_status_chk CHECK (status IN ('booked','handled','short_shipped','cancelled')),
  CONSTRAINT ltr_cons_measure_chk CHECK (tonnes >= 0 AND cubic_metres >= 0 AND freight_tonnes = GREATEST(tonnes, cubic_metres))
);
CREATE INDEX IF NOT EXISTS ix_ltr_cons_customer ON property.ltr_consignment (customer_id);

CREATE TABLE IF NOT EXISTS property.air_movement (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  movement_number text NOT NULL UNIQUE,
  registration    text NOT NULL,
  aircraft_type   text,
  customer_id     uuid REFERENCES property.customer(id),
  operator_name   text NOT NULL,
  landed_on       date NOT NULL,
  departed_on     date,
  mtow_kg         int NOT NULL,
  landing_charge  numeric(12,2),
  parking_days    int,
  parking_charge  numeric(12,2),
  invoice_id      uuid REFERENCES property.ar_invoice(id),
  status          text NOT NULL DEFAULT 'on_ground',
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT air_mtow_chk CHECK (mtow_kg > 0 AND mtow_kg <= 600000),
  CONSTRAINT air_dates_chk CHECK (departed_on IS NULL OR departed_on >= landed_on),
  CONSTRAINT air_status_chk CHECK (status IN ('on_ground','departed','charged'))
);
CREATE INDEX IF NOT EXISTS ix_air_customer ON property.air_movement (customer_id);

CREATE TABLE IF NOT EXISTS property.radio_booking (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_number text NOT NULL UNIQUE,
  customer_id    uuid REFERENCES property.customer(id),
  advertiser     text NOT NULL,
  script         text NOT NULL,
  slot           text NOT NULL,
  spots_per_day  int NOT NULL,
  start_date     date NOT NULL,
  end_date       date NOT NULL,
  total_spots    int NOT NULL,
  rate           numeric(12,2),
  charge         numeric(12,2),
  status         text NOT NULL DEFAULT 'requested',
  status_note    text,
  invoice_id     uuid REFERENCES property.ar_invoice(id),
  booked_in_app  boolean NOT NULL DEFAULT false,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT radio_slot_chk CHECK (slot IN ('breakfast','daytime','drive')),
  CONSTRAINT radio_spots_chk CHECK (spots_per_day BETWEEN 1 AND 12),
  CONSTRAINT radio_dates_chk CHECK (end_date >= start_date),
  CONSTRAINT radio_status_chk CHECK (status IN ('requested','approved','declined','cancelled'))
);
CREATE INDEX IF NOT EXISTS ix_radio_customer ON property.radio_booking (customer_id);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['ent_rate','ltr_ship_call','ltr_consignment','air_movement','radio_booking'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('LTR_CALL', 'Ship call number', 'SC', 1, 5),
  ('LTR_CONSIGNMENT', 'Lighterage consignment number', 'LC', 1, 6),
  ('AIR_MOVEMENT', 'Aircraft movement number', 'AM', 1, 6),
  ('RADIO_BOOKING', 'Radio advertising booking number', 'RA', 1, 6)
ON CONFLICT (code) DO NOTHING;

UPDATE property.csvc_type SET is_active = false, resident_online = false, updated_at = now()
 WHERE code IN ('NIRC-LIGHTER','NIRC-AIRPORT','NIRC-RADIO') AND (is_active OR resident_online);
