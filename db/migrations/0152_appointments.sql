-- =============================================================================
-- 0152_appointments.sql — Customer Appointments (Concierge).
--
-- Staff book an appointment for a customer with a council host (the Mayor, a
-- councillor, the General Manager, a named officer, …) at a start/end time with
-- a subject. Surfaced as a list ("Customer Appointments") and a calendar
-- ("Appointments Calendar"). Hosts are a small configurable registry so each
-- council decides who can be booked.
-- =============================================================================

-- Who an appointment can be booked with (configurable per council).
CREATE TABLE IF NOT EXISTS property.appointment_host (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  title       text,
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.appointment (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_number text UNIQUE,
  customer_id        uuid REFERENCES property.customer(id),
  host_id            uuid REFERENCES property.appointment_host(id),
  host_name          text,                                   -- snapshot of the host at booking time
  subject            text,
  notes              text,
  location           text,
  start_at           timestamptz NOT NULL,
  end_at             timestamptz NOT NULL,
  status             text NOT NULL DEFAULT 'scheduled',       -- scheduled | completed | cancelled | no_show
  cancel_reason      text,
  created_by         uuid,
  updated_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointment_status_chk CHECK (status IN ('scheduled','completed','cancelled','no_show')),
  CONSTRAINT appointment_time_chk CHECK (end_at > start_at)
);
CREATE INDEX IF NOT EXISTS ix_appointment_start ON property.appointment (start_at);
CREATE INDEX IF NOT EXISTS ix_appointment_host  ON property.appointment (host_id, start_at);
CREATE INDEX IF NOT EXISTS ix_appointment_cust  ON property.appointment (customer_id);

DO $$ BEGIN
  IF to_regprocedure('platform.set_row_timestamps()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_appointment_ts ON property.appointment;
    CREATE TRIGGER trg_appointment_ts BEFORE INSERT OR UPDATE ON property.appointment FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    DROP TRIGGER IF EXISTS trg_appointment_host_ts ON property.appointment_host;
    CREATE TRIGGER trg_appointment_host_ts BEFORE INSERT OR UPDATE ON property.appointment_host FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
END $$;

-- Reference number sequence.
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('APPOINTMENT_NUMBER', 'Appointment number', 'AP', 1, 4)
  ON CONFLICT (code) DO NOTHING;

-- Default hosts (councils edit these).
INSERT INTO property.appointment_host (name, title, sort_order)
SELECT * FROM (VALUES
  ('Mayor', 'Office of the Mayor', 10),
  ('Deputy Mayor', 'Office of the Deputy Mayor', 20),
  ('General Manager', 'Office of the General Manager', 30)
) AS v(name, title, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM property.appointment_host);

-- Permissions: full access for the operational roles; view-only for the rest.
UPDATE platform.app_role SET permissions = array_append(permissions, 'appointments.*')
  WHERE code IN ('records_officer','rates_officer') AND NOT ('appointments.*' = ANY(permissions));
UPDATE platform.app_role SET permissions = array_append(permissions, 'appointments.view')
  WHERE code IN ('finance_officer','read_only')
    AND NOT ('appointments.view' = ANY(permissions)) AND NOT ('*' = ANY(permissions));

-- Add "Book an Appointment" to the customer action (cog) menu on existing DBs.
UPDATE meta.grid_view gv
   SET row_actions = gv.row_actions || '[{"code":"book_appointment","label":"Book an Appointment","icon":"calendar"}]'::jsonb
  FROM meta.entity_definition e
 WHERE gv.entity_id = e.id AND e.code = 'customer'
   AND NOT (gv.row_actions @> '[{"code":"book_appointment"}]'::jsonb);

