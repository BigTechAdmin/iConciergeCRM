/* =============================================================================
 * 0443 WHO LOOKED AT THIS RECORD (CRM-13)
 *
 * Every insert, update and delete has been audited since the audit chain was
 * sealed (0326). Reading a record left no trace, so "who has looked at this
 * resident's file" had no answer, and that is the question a privacy complaint
 * asks first.
 *
 *   record_view_setting  which kinds of record count as sensitive enough to log
 *                        a view of, and how long the log is kept
 *   record_view          one row per view: who, when, which record, from which
 *                        screen or from the API
 *
 * APPEND ONLY. A trigger refuses UPDATE outright and refuses DELETE except
 * through property.record_view_purge(), which removes only rows older than the
 * retention period and is what the maintenance tick calls. A person with the
 * database password can still do anything; the point is that the product
 * itself offers no way to tidy away a view, and the purge is audited.
 *
 * One view per person per record per minute. A screen that asks for a record
 * twice while it loads is one look, not two.
 * ===========================================================================*/
CREATE TABLE IF NOT EXISTS property.record_view_setting (
  entity      text PRIMARY KEY,
  label       text NOT NULL,
  is_logged   boolean NOT NULL DEFAULT true,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid
);
INSERT INTO property.record_view_setting (entity, label) VALUES
  ('customer', 'Customer records'),
  ('service_request', 'Service requests'),
  ('complaint', 'Complaints and feedback'),
  ('attachment', 'Documents opened or downloaded')
ON CONFLICT (entity) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.record_view_retention (
  id             smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  retention_days int NOT NULL DEFAULT 2555 CHECK (retention_days >= 30),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid
);
INSERT INTO property.record_view_retention (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.record_view (
  id          bigserial PRIMARY KEY,
  entity      text NOT NULL,
  record_id   uuid NOT NULL,
  user_id     uuid,
  user_name   text,
  via         text NOT NULL DEFAULT 'api' CHECK (via IN ('screen','api')),
  screen      text,
  viewed_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_record_view_record ON property.record_view (entity, record_id, viewed_at DESC);
CREATE INDEX IF NOT EXISTS idx_record_view_user ON property.record_view (user_id, viewed_at DESC);
CREATE INDEX IF NOT EXISTS idx_record_view_when ON property.record_view (viewed_at);

CREATE OR REPLACE FUNCTION property.record_view_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'The record view log cannot be changed.';
  END IF;
  IF COALESCE(current_setting('app.record_view_purge', true), '') <> 'on' THEN
    RAISE EXCEPTION 'The record view log cannot be deleted from, except by the retention purge.';
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS trg_record_view_guard ON property.record_view;
CREATE TRIGGER trg_record_view_guard BEFORE UPDATE OR DELETE ON property.record_view
  FOR EACH ROW EXECUTE FUNCTION property.record_view_guard();

/** Log one view, unless the same person looked at the same record in the last
 *  minute, or this kind of record is not logged. Returns whether a row went in. */
CREATE OR REPLACE FUNCTION property.record_view_log(ent text, rid uuid, uid uuid, uname text, how text, scr text)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  IF rid IS NULL THEN RETURN false; END IF;
  IF NOT COALESCE((SELECT is_logged FROM property.record_view_setting WHERE entity = ent), false) THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM property.record_view v
              WHERE v.entity = ent AND v.record_id = rid AND v.user_id IS NOT DISTINCT FROM uid
                AND v.viewed_at > now() - interval '60 seconds') THEN RETURN false; END IF;
  INSERT INTO property.record_view (entity, record_id, user_id, user_name, via, screen)
  VALUES (ent, rid, uid, uname, CASE WHEN how = 'screen' THEN 'screen' ELSE 'api' END, left(scr, 120));
  RETURN true;
END $$;

/** The only way rows leave the log. */
CREATE OR REPLACE FUNCTION property.record_view_purge() RETURNS int
LANGUAGE plpgsql AS $$
DECLARE n int; days int := (SELECT retention_days FROM property.record_view_retention WHERE id = 1);
BEGIN
  PERFORM set_config('app.record_view_purge', 'on', true);
  DELETE FROM property.record_view WHERE viewed_at < now() - make_interval(days => COALESCE(days, 2555));
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.record_view_purge', 'off', true);
  RETURN n;
END $$;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['record_view_setting','record_view_retention'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
