/* =============================================================================
 * 0433 POOL VEHICLE BOOKINGS FROM STAFF WORKSTATIONS (WP10.22)
 *
 * A plant item marked as a pool vehicle can be booked by any member of staff
 * from My Workspace for a time, a purpose and a destination. Two bookings of
 * one vehicle can never overlap: the database refuses it, not only the screen.
 * The kilometres out and in are recorded when the vehicle is collected and
 * returned, and the return reading goes onto the vehicle's meter the same way
 * any other reading does. The fleet officer sees every booking.
 * ========================================================================== */
ALTER TABLE property.plant ADD COLUMN IF NOT EXISTS is_pool_vehicle boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS property.pool_vehicle_booking (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_number text UNIQUE NOT NULL,
  plant_id       uuid NOT NULL REFERENCES property.plant(id),
  employee_id    uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  booked_by      uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  starts_at      timestamptz NOT NULL,
  ends_at        timestamptz NOT NULL,
  purpose        text NOT NULL,
  destination    text,
  status         text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','out','returned','cancelled')),
  odometer_out   numeric,
  odometer_in    numeric,
  collected_at   timestamptz,
  returned_at    timestamptz,
  return_note    text,
  cancel_reason  text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pool_booking_span_chk CHECK (ends_at > starts_at),
  CONSTRAINT pool_booking_odo_chk CHECK (odometer_in IS NULL OR odometer_out IS NULL OR odometer_in >= odometer_out),
  CONSTRAINT pool_booking_no_overlap EXCLUDE USING gist (plant_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status IN ('booked','out'))
);
CREATE INDEX IF NOT EXISTS ix_pool_booking_emp ON property.pool_vehicle_booking (employee_id, starts_at DESC);

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('POOL_BOOKING_NUMBER', 'Pool vehicle booking number', 'PV', 1, 5)
ON CONFLICT (code) DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_pool_vehicle_booking ON property.pool_vehicle_booking;
CREATE TRIGGER trg_audit_pool_vehicle_booking AFTER INSERT OR UPDATE OR DELETE ON property.pool_vehicle_booking FOR EACH ROW EXECUTE FUNCTION audit.log_change();
