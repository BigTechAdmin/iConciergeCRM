/* =============================================================================
 * 0426 RECURRING SHIFT PATTERNS, BREAK RULES AND AVAILABILITY (WP09.01)
 *
 * A roster was placed shift by shift, every week. A council now keeps:
 *   PATTERNS   a cycle of one to eight weeks of shifts (the pool's two week
 *              rotation, the library's late nights) laid down onto the roster
 *              for as many weeks as it is wanted, as drafts, never twice;
 *   AVAILABILITY  when a person cannot work (a regular day, or a run of dates)
 *              or would prefer to;
 *   RULES      the break a shift of a given length must carry, the longest
 *              shift, and the rest between one shift and the next.
 * Every shift on a week is checked against the rules, the person's
 * availability, their approved leave and their other shifts, and the roster
 * shows what it finds before it is published.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.roster_pattern (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  org_unit_id  uuid REFERENCES property.org_unit(id) ON DELETE SET NULL,
  cycle_weeks  int NOT NULL DEFAULT 1 CHECK (cycle_weeks BETWEEN 1 AND 8),
  is_active    boolean NOT NULL DEFAULT true,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.roster_pattern_shift (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pattern_id   uuid NOT NULL REFERENCES property.roster_pattern(id) ON DELETE CASCADE,
  week_no      int NOT NULL DEFAULT 1 CHECK (week_no BETWEEN 1 AND 8),
  dow          int NOT NULL CHECK (dow BETWEEN 1 AND 7),
  start_min    int NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min      int NOT NULL CHECK (end_min BETWEEN 1 AND 1440),
  break_min    int NOT NULL DEFAULT 0 CHECK (break_min >= 0),
  employee_id  uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  role         text,
  location     text,
  CONSTRAINT roster_pattern_shift_time_chk CHECK (end_min > start_min)
);
CREATE TABLE IF NOT EXISTS property.roster_availability (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id  uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  kind         text NOT NULL DEFAULT 'unavailable' CHECK (kind IN ('unavailable','preferred')),
  dow          int CHECK (dow IS NULL OR dow BETWEEN 1 AND 7),
  from_date    date,
  to_date      date,
  start_min    int CHECK (start_min IS NULL OR start_min BETWEEN 0 AND 1439),
  end_min      int CHECK (end_min IS NULL OR end_min BETWEEN 1 AND 1440),
  note         text,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roster_availability_when_chk CHECK (dow IS NOT NULL OR from_date IS NOT NULL),
  CONSTRAINT roster_availability_dates_chk CHECK (to_date IS NULL OR from_date IS NULL OR to_date >= from_date)
);
CREATE INDEX IF NOT EXISTS idx_roster_availability_emp ON property.roster_availability (employee_id);
ALTER TABLE property.roster_shift ADD COLUMN IF NOT EXISTS pattern_id uuid REFERENCES property.roster_pattern(id) ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS property.roster_rule (
  code       text PRIMARY KEY,
  label      text NOT NULL,
  value      numeric(8,2) NOT NULL,
  is_active  boolean NOT NULL DEFAULT true,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.roster_rule (code, label, value) VALUES
  ('break_after_hours', 'A shift longer than this many hours carries a meal break', 5),
  ('min_break_minutes', 'The meal break is at least this many minutes', 30),
  ('max_shift_hours', 'No shift is longer than this many hours', 12),
  ('min_rest_hours', 'At least this many hours between one shift and the next', 10)
ON CONFLICT (code) DO NOTHING;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['roster_pattern','roster_pattern_shift','roster_availability','roster_rule'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
