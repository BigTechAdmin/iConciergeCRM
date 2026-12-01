/* =============================================================================
 * 0408 PLANT SERVICE HISTORY, REGISTRATION AND INSPECTION EXPIRY, AND THE
 * ATTRACTIVE ITEMS REGISTER (WP10.14, WP10.19, WP10.21, WP10.23, WP10.17)
 *
 * SERVICE HISTORY. Recording a service used to overwrite the regime's last
 * service; every service is now kept: when, at what reading, what was done,
 * what it cost, and the job it was charged to.
 *
 * COMPLIANCE. Each machine's registration, inspections, certifications and
 * insurance, with the date each expires. Renewing one keeps the old one, and a
 * staff reminder goes before each expires.
 *
 * ATTRACTIVE ITEMS. Laptops, phones, tools and cameras that are tracked but not
 * capitalised: who has each, where it is, when it was last sighted, and what
 * happened to it.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.plant_service_record (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id      uuid NOT NULL REFERENCES property.plant(id) ON DELETE CASCADE,
  regime_id     uuid REFERENCES property.plant_service_regime(id) ON DELETE SET NULL,
  service_date  date NOT NULL,
  reading       numeric,
  description   text,
  cost          numeric(12,2),
  job_id        uuid REFERENCES property.job(id) ON DELETE SET NULL,
  performed_by  text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_plant_service_record ON property.plant_service_record (plant_id, service_date DESC);
/* What was recorded before history was kept comes across as one record each. */
INSERT INTO property.plant_service_record (plant_id, regime_id, service_date, reading, description)
SELECT r.plant_id, r.id, r.last_service_date, r.last_service_reading, r.name || ' (recorded before service history was kept)'
  FROM property.plant_service_regime r
 WHERE r.last_service_date IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM property.plant_service_record s WHERE s.regime_id = r.id);

CREATE TABLE IF NOT EXISTS property.plant_compliance (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id       uuid NOT NULL REFERENCES property.plant(id) ON DELETE CASCADE,
  kind           text NOT NULL CHECK (kind IN ('registration','inspection','certification','insurance')),
  name           text NOT NULL,
  reference      text,
  issued_on      date,
  expires_on     date NOT NULL,
  provider       text,
  premium        numeric(12,2),
  sum_insured    numeric(14,2),
  status         text NOT NULL DEFAULT 'current' CHECK (status IN ('current','renewed','lapsed')),
  renewed_by_id  uuid REFERENCES property.plant_compliance(id) ON DELETE SET NULL,
  notes          text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_plant_compliance_expiry ON property.plant_compliance (expires_on) WHERE status = 'current';

CREATE TABLE IF NOT EXISTS property.attractive_item (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_number           text UNIQUE NOT NULL,
  description           text NOT NULL,
  category              text NOT NULL DEFAULT 'equipment',
  make_model            text,
  serial_number         text,
  location              text,
  cost_centre_id        uuid REFERENCES property.gl_cost_centre(id) ON DELETE SET NULL,
  custodian_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  purchase_date         date,
  cost                  numeric(12,2),
  supplier              text,
  status                text NOT NULL DEFAULT 'in_use' CHECK (status IN ('in_use','in_store','lost','stolen','disposed')),
  status_date           date,
  status_note           text,
  last_sighted_on       date,
  last_sighted_by       text,
  notes                 text,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_attractive_item_serial ON property.attractive_item (lower(serial_number)) WHERE serial_number IS NOT NULL AND status NOT IN ('disposed');
CREATE TABLE IF NOT EXISTS property.attractive_item_event (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id     uuid NOT NULL REFERENCES property.attractive_item(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('added','issued','returned','sighted','moved','lost','stolen','disposed','found')),
  detail      text,
  at          date NOT NULL DEFAULT current_date,
  by_user     uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits)
SELECT 'ATTRACTIVE_ITEM', 'Attractive item number', 'AI', 1, 5
 WHERE NOT EXISTS (SELECT 1 FROM meta.sequence_generator WHERE code='ATTRACTIVE_ITEM');

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['plant_service_record','plant_compliance','attractive_item','attractive_item_event'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
