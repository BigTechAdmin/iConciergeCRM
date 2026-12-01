/* =============================================================================
 * 0412 RANGER SERVICES: INSPECTIONS, FIREBREAKS, COMPLIANCE CASES, WORKS ON THE
 * RATES, AND BUSHFIRE VOLUNTEERS (WP13.13 to WP13.21)
 *
 * LICENSED PREMISES (kennels, catteries, and the like) each carry an inspection
 * cycle; an inspection is scheduled, carried out and recorded, and the next one
 * falls due from it. Overdue ones are listed and a staff reminder goes before
 * each is due.
 *
 * FIREBREAKS. A season's firebreak program: the properties to be inspected by
 * the council's fire break order date, each inspection's result, and a notice
 * from a failed one.
 *
 * COMPLIANCE CASES. An alleged breach of a local law (noise, property
 * maintenance, an abandoned vehicle, dumping, a fire hazard) before, or
 * without, an order: who and where, the nature of it, the evidence, the steps,
 * the deadline in any notice, and how it ended.
 *
 * WORKS ON THE RATES. Work the council carries out when an order is not
 * complied with can be put on the property's rate assessment as a land charge,
 * as well as charged to the person.
 *
 * VOLUNTEERS. Bushfire brigade members with their contact details, next of
 * kin, and the clearances, licences and first aid certificates that expire.
 * Medical information is held separately and seen only by those given the
 * permission for it.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.ranger_premises (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name              text NOT NULL,
  premises_type     text NOT NULL DEFAULT 'kennel',
  licence_number    text,
  property_id       uuid REFERENCES property.property(id) ON DELETE SET NULL,
  customer_id       uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  cycle_months      int NOT NULL DEFAULT 12 CHECK (cycle_months BETWEEN 1 AND 60),
  next_due_on       date,
  is_active         boolean NOT NULL DEFAULT true,
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.ranger_inspection (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_number text UNIQUE NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('licensed_premises','firebreak','ad_hoc')),
  premises_id       uuid REFERENCES property.ranger_premises(id) ON DELETE SET NULL,
  property_id       uuid REFERENCES property.property(id) ON DELETE SET NULL,
  customer_id       uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  season            text,
  scheduled_for     date,
  conducted_at      timestamptz,
  officer_id        uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  result            text CHECK (result IS NULL OR result IN ('compliant','non_compliant','not_inspected')),
  findings          text,
  comply_by         date,
  reinspection_of   uuid REFERENCES property.ranger_inspection(id) ON DELETE SET NULL,
  infringement_id   uuid REFERENCES property.infringement(id) ON DELETE SET NULL,
  order_id          uuid REFERENCES property.regulatory_order(id) ON DELETE SET NULL,
  case_id           uuid,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ranger_inspection_due ON property.ranger_inspection (scheduled_for) WHERE conducted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_firebreak_property_season ON property.ranger_inspection (property_id, season) WHERE kind = 'firebreak' AND reinspection_of IS NULL;

CREATE TABLE IF NOT EXISTS property.compliance_case (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_number             text UNIQUE NOT NULL,
  category                text NOT NULL CHECK (category IN ('noise','property_maintenance','abandoned_vehicle','illegal_dumping','fire_hazard','animal_nuisance','other')),
  property_id             uuid REFERENCES property.property(id) ON DELETE SET NULL,
  location_text           text,
  customer_id             uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  subject_name            text,
  complainant_customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  description             text NOT NULL,
  received_at             timestamptz NOT NULL DEFAULT now(),
  officer_id              uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  status                  text NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','notice_issued','resolved','closed_no_action','escalated')),
  notice_issued_on        date,
  comply_by               date,
  outcome                 text,
  closed_at               timestamptz,
  order_id                uuid REFERENCES property.regulatory_order(id) ON DELETE SET NULL,
  infringement_id         uuid REFERENCES property.infringement(id) ON DELETE SET NULL,
  service_request_id      uuid,
  created_by              uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.compliance_case_event (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id     uuid NOT NULL REFERENCES property.compliance_case(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  detail      text,
  officer_id  uuid,
  at          timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE property.order_work ADD COLUMN IF NOT EXISTS assessment_txn_id uuid;
INSERT INTO property.land_charge_type (code, name, description, income_account_id, is_active)
SELECT 'ORD_WORKS', 'Works carried out by the council under an order', 'The cost of work the council carried out when an order was not complied with, recovered on the rates.',
       (SELECT id FROM property.gl_account WHERE code='4300' LIMIT 1), true
 WHERE NOT EXISTS (SELECT 1 FROM property.land_charge_type WHERE code='ORD_WORKS');

CREATE TABLE IF NOT EXISTS property.volunteer (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_number      text UNIQUE NOT NULL,
  brigade            text NOT NULL,
  first_name         text NOT NULL,
  last_name          text NOT NULL,
  role               text,
  email              text,
  phone              text,
  address            text,
  date_joined        date,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','resigned')),
  next_of_kin_name   text,
  next_of_kin_phone  text,
  next_of_kin_relationship text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.volunteer_medical (
  volunteer_id  uuid PRIMARY KEY REFERENCES property.volunteer(id) ON DELETE CASCADE,
  information   text,
  updated_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.volunteer_credential (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  volunteer_id  uuid NOT NULL REFERENCES property.volunteer(id) ON DELETE CASCADE,
  kind          text NOT NULL,
  reference     text,
  issued_on     date,
  expires_on    date,
  notes         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_volunteer_credential_expiry ON property.volunteer_credential (expires_on);

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('RANGER_INSPECTION_NUMBER', 'Ranger inspection number', 'RI', 1, 5),
  ('COMPLIANCE_CASE_NUMBER', 'Compliance case number', 'CC', 1, 5),
  ('VOLUNTEER_NUMBER', 'Volunteer member number', 'VB', 1, 4)
ON CONFLICT (code) DO NOTHING;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['ranger_premises','ranger_inspection','compliance_case','compliance_case_event','volunteer','volunteer_medical','volunteer_credential'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
