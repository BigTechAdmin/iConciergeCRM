-- =============================================================================
-- 0343  APPLICATION TYPES BY STATE, AND A CLOCK THAT COUNTS THE STATE'S WAY
--
-- Requirements list v0.1, Release 1, M04 WP14.12: WA planning and building
-- application types (Planning and Development Act 2005, Building Act 2011) and
-- their statutory timeframes, beside the NSW ones the register was built with.
--
-- Three things a WA council needs that a NSW one did not:
--   1. The types themselves, active for a WA council and not for a NSW one
--      (seed 0172 adds them; property.apply_planning_jurisdiction switches).
--   2. A clock in business days. A WA building permit is decided in 10 or 25
--      business days, counted from the day after lodgement, and the permit
--      authority's clock stops while it waits for information it asked for.
--   3. A longer period once an application is advertised: a WA development
--      application is decided in 60 days, or 90 if it is advertised.
-- =============================================================================

ALTER TABLE property.da_application_type ADD COLUMN IF NOT EXISTS jurisdiction text;
ALTER TABLE property.da_application_type ADD COLUMN IF NOT EXISTS days_basis text NOT NULL DEFAULT 'calendar';
ALTER TABLE property.da_application_type ADD COLUMN IF NOT EXISTS advertised_days int;
ALTER TABLE property.da_application_type ADD COLUMN IF NOT EXISTS legislation text;
ALTER TABLE property.da_application_type ADD COLUMN IF NOT EXISTS deemed_refusal boolean NOT NULL DEFAULT false;
DO $$ BEGIN
  ALTER TABLE property.da_application_type ADD CONSTRAINT da_type_days_basis_chk CHECK (days_basis IN ('calendar', 'business'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

/* The types seed 0039 shipped are NSW law. Named as such, so a WA council does
   not offer a Complying Development Certificate. */
UPDATE property.da_application_type SET jurisdiction = 'NSW',
       legislation = COALESCE(legislation, CASE code
         WHEN 'S68' THEN 'Local Government Act 1993 (NSW) s 68'
         ELSE 'Environmental Planning and Assessment Act 1979 (NSW)' END)
 WHERE code IN ('DA', 'CDC', 'CC', 'OC', 'SC', 'S68', 'MOD') AND jurisdiction IS NULL;

ALTER TABLE property.da_application ADD COLUMN IF NOT EXISTS days_basis text NOT NULL DEFAULT 'calendar';
DO $$ BEGIN
  ALTER TABLE property.da_application ADD CONSTRAINT da_application_days_basis_chk CHECK (days_basis IN ('calendar', 'business'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

/* Days between two dates the way this application counts them. Calendar is
   b - a, exactly as before. Business days are counted from the day after a,
   skipping weekends and the public holidays of the council's state. */
CREATE OR REPLACE FUNCTION property.da_clock_days(basis text, a date, b date)
RETURNS int LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN a IS NULL OR b IS NULL THEN 0
    WHEN basis = 'business' THEN COALESCE(property.business_days_between(a, b, NULL), 0)
    ELSE (b - a) END;
$$;

/* An application takes its type's counting at lodgement, and its type's longer
   period the day advertising starts. */
CREATE OR REPLACE FUNCTION property.trg_da_clock_rules() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE t record;
BEGIN
  SELECT days_basis, advertised_days, statutory_days INTO t FROM property.da_application_type WHERE id = NEW.type_id;
  IF TG_OP = 'INSERT' THEN
    IF t.days_basis IS NOT NULL THEN NEW.days_basis := t.days_basis; END IF;
  END IF;
  IF t.advertised_days IS NOT NULL AND NEW.notification_start IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.notification_start IS NULL)
     AND COALESCE(NEW.statutory_days, 0) < t.advertised_days THEN
    NEW.statutory_days := t.advertised_days;
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_da_clock_rules ON property.da_application;
CREATE TRIGGER trg_da_clock_rules BEFORE INSERT OR UPDATE OF notification_start, type_id ON property.da_application
  FOR EACH ROW EXECUTE FUNCTION property.trg_da_clock_rules();

/* Which types a council offers follows its state, as the disposal authorities
   do (migration 0341). A type with no state is offered everywhere. A type of
   the other state stays on for as long as an undetermined application of that
   type is open, so nothing in progress loses its type. */
CREATE OR REPLACE FUNCTION property.apply_planning_jurisdiction(p_juris text)
RETURNS int LANGUAGE plpgsql AS $fn$
DECLARE j text := upper(trim(COALESCE(p_juris, '')));
        n int;
BEGIN
  j := CASE j WHEN 'NEW SOUTH WALES' THEN 'NSW' WHEN 'WESTERN AUSTRALIA' THEN 'WA' ELSE j END;
  IF j NOT IN ('NSW', 'WA') THEN RETURN 0; END IF;
  UPDATE property.da_application_type t
     SET is_active = (t.jurisdiction = j
                      OR EXISTS (SELECT 1 FROM property.da_application a WHERE a.type_id = t.id AND a.determination_date IS NULL)),
         updated_at = now()
   WHERE t.jurisdiction IS NOT NULL
     AND t.is_active IS DISTINCT FROM (t.jurisdiction = j
                      OR EXISTS (SELECT 1 FROM property.da_application a WHERE a.type_id = t.id AND a.determination_date IS NULL));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $fn$;
