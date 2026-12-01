/* =============================================================================
 * 0441 SERVICE LEVELS THAT KNOW WHEN THE COUNCIL IS OPEN (CRM-03)
 *
 * A request's due date used to be "received plus so many minutes" on the
 * calendar. A request lodged at 4:55 pm on the Friday before a long weekend
 * was therefore due on the Monday holiday, and the overdue list counted the
 * weekend against the officer. This migration gives service levels a calendar.
 *
 *   sla_calendar             the council's opening hours, one row per day of
 *   sla_calendar_hours       the week, plus closure days (the Christmas
 *   sla_closure              shutdown). Public holidays come from
 *                            property.public_holiday, the same table payroll
 *                            and the meeting notice clock read, so nothing can
 *                            disagree about what a working day is.
 *   sr_sla_policy            a response target and a resolution target per
 *                            request type and priority, each in business
 *                            hours, business days, calendar hours or calendar
 *                            days. A request type with no policy keeps the
 *                            minutes it always had, so nothing already set up
 *                            moves.
 *   sr_sla_settings          what counts as a response, and the default
 *                            warning percentage.
 *   sr_sla_escalation_rule   who is warned, who is told at breach, who it is
 *                            escalated to and when, by type, team or division.
 *   sr_sla_event             every warning, breach and escalation, once each.
 *
 * The arithmetic is done by the database (functions below) for the reason
 * 0203 gives for business days: one implementation, read by every screen.
 *
 * Stop the clock: a status can stop the clock (Awaiting customer, Referred to
 * another authority). A trigger pauses the service level when a request enters
 * one and moves the due dates on by the business time it spent there when it
 * leaves, so every path that changes a status (staff screen, workflow, resident
 * app, referral) is covered without each one remembering to.
 * ===========================================================================*/

-- ---- 1. The calendar -------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sla_calendar (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE,
  is_default  boolean NOT NULL DEFAULT false,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sla_calendar_default ON property.sla_calendar ((true)) WHERE is_default;

-- isodow: 1 Monday to 7 Sunday. One opening span per day; a day with no row is
-- closed.
CREATE TABLE IF NOT EXISTS property.sla_calendar_hours (
  calendar_id uuid NOT NULL REFERENCES property.sla_calendar(id) ON DELETE CASCADE,
  isodow      smallint NOT NULL CHECK (isodow BETWEEN 1 AND 7),
  opens       time NOT NULL,
  closes      time NOT NULL,
  PRIMARY KEY (calendar_id, isodow),
  CONSTRAINT sla_calendar_hours_span_chk CHECK (closes > opens)
);

CREATE TABLE IF NOT EXISTS property.sla_closure (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  calendar_id  uuid NOT NULL REFERENCES property.sla_calendar(id) ON DELETE CASCADE,
  closure_date date NOT NULL,
  name         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  UNIQUE (calendar_id, closure_date)
);

INSERT INTO property.sla_calendar (name, is_default, notes)
SELECT 'Council business hours', true, 'Monday to Friday, 8:30 am to 5:00 pm. Change the hours to the council''s own.'
 WHERE NOT EXISTS (SELECT 1 FROM property.sla_calendar);
INSERT INTO property.sla_calendar_hours (calendar_id, isodow, opens, closes)
SELECT c.id, d, '08:30', '17:00' FROM property.sla_calendar c CROSS JOIN generate_series(1,5) d
 WHERE c.is_default AND NOT EXISTS (SELECT 1 FROM property.sla_calendar_hours h WHERE h.calendar_id = c.id);

-- ---- 2. The arithmetic -----------------------------------------------------
CREATE OR REPLACE FUNCTION property.council_timezone() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT c.timezone FROM platform.council c ORDER BY c.created_at LIMIT 1), 'Australia/Sydney');
$$;

CREATE OR REPLACE FUNCTION property.sla_default_calendar() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT id FROM property.sla_calendar ORDER BY is_default DESC, created_at LIMIT 1;
$$;

/** The span the council is open on local date `d`, or NULLs when it is closed
 *  (no hours that weekday, a closure day, or a public holiday). */
CREATE OR REPLACE FUNCTION property.sla_open_span(cal uuid, d date, OUT opens_at timestamptz, OUT closes_at timestamptz)
LANGUAGE plpgsql STABLE AS $$
DECLARE tz text := property.council_timezone(); h record;
BEGIN
  SELECT opens, closes INTO h FROM property.sla_calendar_hours
   WHERE calendar_id = COALESCE(cal, property.sla_default_calendar()) AND isodow = extract(isodow FROM d)::int;
  IF NOT FOUND THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM property.sla_closure WHERE calendar_id = COALESCE(cal, property.sla_default_calendar()) AND closure_date = d) THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM property.public_holiday p
              WHERE p.holiday_date = d AND p.is_observed AND p.holiday_kind = 'public' AND p.region IS NULL
                AND p.jurisdiction = property.council_state_code()) THEN RETURN; END IF;
  opens_at  := (d + h.opens)  AT TIME ZONE tz;
  closes_at := (d + h.closes) AT TIME ZONE tz;
END $$;

/** `start` plus `mins` minutes of opening time. */
CREATE OR REPLACE FUNCTION property.sla_add_business_minutes(start timestamptz, mins numeric, cal uuid DEFAULT NULL)
RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$
DECLARE tz text := property.council_timezone(); togo numeric := COALESCE(mins, 0);
        d date; cur timestamptz := start; sp record; s timestamptz; avail numeric; spun int := 0;
BEGIN
  IF start IS NULL THEN RETURN NULL; END IF;
  IF togo <= 0 THEN RETURN start; END IF;
  d := (start AT TIME ZONE tz)::date;
  LOOP
    spun := spun + 1;
    IF spun > 4000 THEN RAISE EXCEPTION 'sla_add_business_minutes: the calendar has no opening hours'; END IF;
    SELECT * INTO sp FROM property.sla_open_span(cal, d);
    IF sp.opens_at IS NOT NULL THEN
      s := greatest(cur, sp.opens_at);
      IF s < sp.closes_at THEN
        avail := extract(epoch FROM sp.closes_at - s) / 60.0;
        IF avail >= togo THEN RETURN s + make_interval(secs => togo * 60); END IF;
        togo := togo - avail;
      END IF;
    END IF;
    d := d + 1;
    cur := d::timestamp AT TIME ZONE tz;
  END LOOP;
END $$;

/** Minutes of opening time between `a` and `b` (0 when b is not after a). */
CREATE OR REPLACE FUNCTION property.sla_business_minutes_between(a timestamptz, b timestamptz, cal uuid DEFAULT NULL)
RETURNS numeric LANGUAGE plpgsql STABLE AS $$
DECLARE tz text := property.council_timezone(); d date; last date; sp record; total numeric := 0; spun int := 0;
BEGIN
  IF a IS NULL OR b IS NULL OR b <= a THEN RETURN 0; END IF;
  d := (a AT TIME ZONE tz)::date; last := (b AT TIME ZONE tz)::date;
  WHILE d <= last LOOP
    spun := spun + 1;
    IF spun > 4000 THEN EXIT; END IF;
    SELECT * INTO sp FROM property.sla_open_span(cal, d);
    IF sp.opens_at IS NOT NULL AND least(b, sp.closes_at) > greatest(a, sp.opens_at) THEN
      total := total + extract(epoch FROM least(b, sp.closes_at) - greatest(a, sp.opens_at)) / 60.0;
    END IF;
    d := d + 1;
  END LOOP;
  RETURN round(total, 2);
END $$;

/** Close of business on the n-th open day after the day `start` falls on. The
 *  lodgement day is not counted, the same convention add_business_days uses, so
 *  "within 2 business days" of a Friday request is close of business Tuesday. */
CREATE OR REPLACE FUNCTION property.sla_add_business_days(start timestamptz, n int, cal uuid DEFAULT NULL)
RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$
DECLARE tz text := property.council_timezone(); d date; togo int := greatest(COALESCE(n, 0), 0); sp record; spun int := 0;
BEGIN
  IF start IS NULL THEN RETURN NULL; END IF;
  d := (start AT TIME ZONE tz)::date;
  IF togo = 0 THEN
    LOOP
      spun := spun + 1; IF spun > 4000 THEN RAISE EXCEPTION 'sla_add_business_days: the calendar has no opening hours'; END IF;
      SELECT * INTO sp FROM property.sla_open_span(cal, d);
      IF sp.closes_at IS NOT NULL AND sp.closes_at > start THEN RETURN sp.closes_at; END IF;
      d := d + 1;
    END LOOP;
  END IF;
  LOOP
    spun := spun + 1; IF spun > 4000 THEN RAISE EXCEPTION 'sla_add_business_days: the calendar has no opening hours'; END IF;
    d := d + 1;
    SELECT * INTO sp FROM property.sla_open_span(cal, d);
    IF sp.opens_at IS NOT NULL THEN
      togo := togo - 1;
      IF togo = 0 THEN RETURN sp.closes_at; END IF;
    END IF;
  END LOOP;
END $$;

/** One target: an amount in a unit, from a start. */
CREATE OR REPLACE FUNCTION property.sla_due(start timestamptz, amount numeric, unit text, cal uuid DEFAULT NULL)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN start IS NULL OR amount IS NULL THEN NULL
    WHEN unit = 'business_hours' THEN property.sla_add_business_minutes(start, amount * 60, cal)
    WHEN unit = 'business_days'  THEN property.sla_add_business_days(start, amount::int, cal)
    WHEN unit = 'calendar_hours' THEN start + make_interval(secs => amount * 3600)
    WHEN unit = 'calendar_days'  THEN start + make_interval(days => amount::int)
    WHEN unit = 'minutes'        THEN start + make_interval(secs => amount * 60)
  END;
$$;

-- ---- 3. Policy, settings and escalation ------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_sla_policy (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type_id           uuid REFERENCES property.sr_request_type(id) ON DELETE CASCADE,
  priority          text CHECK (priority IN ('low','normal','high','urgent')),
  calendar_id       uuid REFERENCES property.sla_calendar(id) ON DELETE SET NULL,
  response_amount   numeric CHECK (response_amount IS NULL OR response_amount >= 0),
  response_unit     text CHECK (response_unit IN ('business_hours','business_days','calendar_hours','calendar_days')),
  resolution_amount numeric CHECK (resolution_amount IS NULL OR resolution_amount >= 0),
  resolution_unit   text CHECK (resolution_unit IN ('business_hours','business_days','calendar_hours','calendar_days')),
  is_active         boolean NOT NULL DEFAULT true,
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_by        uuid,
  CONSTRAINT sr_sla_policy_response_chk CHECK ((response_amount IS NULL) = (response_unit IS NULL)),
  CONSTRAINT sr_sla_policy_resolution_chk CHECK ((resolution_amount IS NULL) = (resolution_unit IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sr_sla_policy_scope ON property.sr_sla_policy
  (COALESCE(type_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(priority, ''));

CREATE TABLE IF NOT EXISTS property.sr_sla_settings (
  id                        smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  response_on_assignment    boolean NOT NULL DEFAULT true,
  response_on_status_change boolean NOT NULL DEFAULT true,
  response_on_public_comment boolean NOT NULL DEFAULT true,
  warn_percent              int NOT NULL DEFAULT 75 CHECK (warn_percent BETWEEN 1 AND 99),
  escalate_after_hours      numeric NOT NULL DEFAULT 8 CHECK (escalate_after_hours >= 0),
  is_enabled                boolean NOT NULL DEFAULT true,
  updated_at                timestamptz NOT NULL DEFAULT now(),
  updated_by                uuid
);
INSERT INTO property.sr_sla_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.sr_sla_escalation_rule (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                 text NOT NULL,
  type_id              uuid REFERENCES property.sr_request_type(id) ON DELETE CASCADE,
  action_group_id      uuid REFERENCES property.sr_action_group(id) ON DELETE CASCADE,
  org_unit_id          uuid REFERENCES property.sr_org_unit(id) ON DELETE CASCADE,
  warn_percent         int CHECK (warn_percent IS NULL OR warn_percent BETWEEN 1 AND 99),
  warn_officer         boolean NOT NULL DEFAULT true,
  leader_emails        text[] NOT NULL DEFAULT '{}',
  manager_emails       text[] NOT NULL DEFAULT '{}',
  escalate_after_hours numeric CHECK (escalate_after_hours IS NULL OR escalate_after_hours >= 0),
  raise_priority       boolean NOT NULL DEFAULT false,
  is_active            boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  updated_by           uuid
);

-- A status can stop the clock.
ALTER TABLE property.sr_status ADD COLUMN IF NOT EXISTS stops_clock boolean NOT NULL DEFAULT false;

ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS sla_policy_id      uuid REFERENCES property.sr_sla_policy(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sla_calendar_id    uuid REFERENCES property.sla_calendar(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sla_business       boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS response_due_at    timestamptz,
  ADD COLUMN IF NOT EXISTS responded_at       timestamptz,
  ADD COLUMN IF NOT EXISTS responded_how      text,
  ADD COLUMN IF NOT EXISTS sla_paused_at      timestamptz,
  ADD COLUMN IF NOT EXISTS sla_paused_minutes numeric NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_service_request_open_due ON property.service_request (due_date)
  WHERE finalised_date IS NULL AND is_draft = false;

CREATE TABLE IF NOT EXISTS property.sr_sla_event (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  uuid NOT NULL REFERENCES property.service_request(id) ON DELETE CASCADE,
  target      text NOT NULL CHECK (target IN ('response','resolution')),
  kind        text NOT NULL CHECK (kind IN ('warning','breach','escalation')),
  due_at      timestamptz NOT NULL,
  fired_at    timestamptz NOT NULL DEFAULT now(),
  recipients  text[] NOT NULL DEFAULT '{}',
  priority_from text,
  priority_to   text,
  detail      text,
  UNIQUE (request_id, target, kind, due_at)
);
CREATE INDEX IF NOT EXISTS idx_sr_sla_event_request ON property.sr_sla_event (request_id, fired_at);

/** The policy that governs a type at a priority: type and priority, then type,
 *  then priority, then the council-wide default. */
CREATE OR REPLACE FUNCTION property.sr_sla_policy_for(t uuid, p text) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT id FROM property.sr_sla_policy
   WHERE is_active AND (type_id = t OR type_id IS NULL) AND (priority = p OR priority IS NULL)
   ORDER BY (type_id IS NOT NULL) DESC, (priority IS NOT NULL) DESC
   LIMIT 1;
$$;

/** Both targets for a request of type `t` at priority `p` received at `start`.
 *  With no policy the type's own minutes are used, on the calendar, exactly as
 *  before this migration. */
CREATE OR REPLACE FUNCTION property.sr_sla_targets(t uuid, p text, start timestamptz,
  OUT policy_id uuid, OUT calendar_id uuid, OUT response_due timestamptz, OUT resolution_due timestamptz, OUT business boolean)
LANGUAGE plpgsql STABLE AS $$
DECLARE pol record; ty record;
BEGIN
  policy_id := property.sr_sla_policy_for(t, p);
  IF policy_id IS NOT NULL THEN
    SELECT * INTO pol FROM property.sr_sla_policy WHERE id = policy_id;
    calendar_id := COALESCE(pol.calendar_id, property.sla_default_calendar());
    response_due := property.sla_due(start, pol.response_amount, pol.response_unit, calendar_id);
    resolution_due := property.sla_due(start, pol.resolution_amount, pol.resolution_unit, calendar_id);
    business := COALESCE(pol.resolution_unit, pol.response_unit) LIKE 'business_%';
  END IF;
  SELECT response_minutes, sla_minutes INTO ty FROM property.sr_request_type WHERE id = t;
  IF response_due IS NULL AND COALESCE(ty.response_minutes, 0) > 0 THEN
    response_due := start + make_interval(secs => ty.response_minutes * 60);
  END IF;
  IF resolution_due IS NULL AND COALESCE(ty.sla_minutes, 0) > 0 THEN
    resolution_due := start + make_interval(secs => ty.sla_minutes * 60);
  END IF;
  business := COALESCE(business, false);
END $$;

-- ---- 4. The clock: response, pause and resume, in one trigger --------------
CREATE OR REPLACE FUNCTION property.sr_sla_clock() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE s record; was_stop boolean; now_stop boolean; gap numeric; span interval;
BEGIN
  SELECT * INTO s FROM property.sr_sla_settings WHERE id = 1;
  IF TG_OP = 'UPDATE' THEN
    -- The first qualifying action is the response.
    IF NEW.responded_at IS NULL AND NOT NEW.is_draft AND OLD.is_draft = false THEN
      IF COALESCE(s.response_on_assignment, true)
         AND ((NEW.officer_user_id IS DISTINCT FROM OLD.officer_user_id AND NEW.officer_user_id IS NOT NULL)
           OR (NEW.officer_email IS DISTINCT FROM OLD.officer_email AND NEW.officer_email IS NOT NULL)) THEN
        NEW.responded_at := now(); NEW.responded_how := 'assignment';
      ELSIF COALESCE(s.response_on_status_change, true) AND NEW.status_id IS DISTINCT FROM OLD.status_id THEN
        NEW.responded_at := now(); NEW.responded_how := 'status_change';
      END IF;
    END IF;
    IF NEW.status_id IS DISTINCT FROM OLD.status_id AND NEW.finalised_date IS NULL THEN
      SELECT stops_clock INTO was_stop FROM property.sr_status WHERE id = OLD.status_id;
      SELECT stops_clock INTO now_stop FROM property.sr_status WHERE id = NEW.status_id;
      IF COALESCE(now_stop, false) AND NOT COALESCE(was_stop, false) AND NEW.sla_paused_at IS NULL THEN
        NEW.sla_paused_at := now();
      ELSIF NOT COALESCE(now_stop, false) AND NEW.sla_paused_at IS NOT NULL THEN
        IF NEW.sla_business THEN
          gap := property.sla_business_minutes_between(NEW.sla_paused_at, now(), NEW.sla_calendar_id);
          NEW.due_date := property.sla_add_business_minutes(NEW.due_date, gap, NEW.sla_calendar_id);
          IF NEW.responded_at IS NULL THEN
            NEW.response_due_at := property.sla_add_business_minutes(NEW.response_due_at, gap, NEW.sla_calendar_id);
          END IF;
        ELSE
          span := now() - NEW.sla_paused_at;
          gap := extract(epoch FROM span) / 60.0;
          NEW.due_date := NEW.due_date + span;
          IF NEW.responded_at IS NULL THEN NEW.response_due_at := NEW.response_due_at + span; END IF;
        END IF;
        NEW.sla_paused_minutes := COALESCE(NEW.sla_paused_minutes, 0) + round(COALESCE(gap, 0), 2);
        NEW.sla_paused_at := NULL;
      END IF;
    END IF;
    IF NEW.finalised_date IS NOT NULL AND OLD.finalised_date IS NULL AND NEW.sla_paused_at IS NOT NULL THEN
      NEW.sla_paused_at := NULL;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_sr_sla_clock ON property.service_request;
CREATE TRIGGER trg_sr_sla_clock BEFORE UPDATE ON property.service_request
  FOR EACH ROW EXECUTE FUNCTION property.sr_sla_clock();

-- A comment the customer can see, written by staff, is a response.
CREATE OR REPLACE FUNCTION property.sr_sla_comment_response() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_internal = false AND COALESCE(NEW.author_kind, 'staff') = 'staff'
     AND COALESCE((SELECT response_on_public_comment FROM property.sr_sla_settings WHERE id = 1), true) THEN
    UPDATE property.service_request SET responded_at = now(), responded_how = 'public_comment'
     WHERE id = NEW.request_id AND responded_at IS NULL AND is_draft = false;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_sr_sla_comment_response ON property.sr_comment;
CREATE TRIGGER trg_sr_sla_comment_response AFTER INSERT ON property.sr_comment
  FOR EACH ROW EXECUTE FUNCTION property.sr_sla_comment_response();

-- Two statuses that stop the clock, the two the specification names.
INSERT INTO property.sr_status (code, name, stage, is_open, is_final, color, sort_order, is_active, stops_clock) VALUES
  ('awaiting_customer', 'Awaiting Customer', 'actioned', true, false, '#B7791F', 35, true, true),
  ('referred_elsewhere', 'Referred to Another Authority', 'actioned', true, false, '#6B46C1', 36, true, true)
ON CONFLICT (code) DO NOTHING;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['sla_calendar','sla_calendar_hours','sla_closure','sr_sla_policy','sr_sla_settings','sr_sla_escalation_rule','sr_sla_event'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
