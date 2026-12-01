-- =============================================================================
-- 0336  AVAILABILITY, MEASURED; PLANNED MAINTENANCE; INCIDENTS AGAINST TARGETS
--
-- Requirements list v0.1, Release 1, M03: WF-H1 (measured availability against
-- 99.9 per cent, with exclusions), WF-H2 and BR-E12 (Priority 1 response in 30
-- minutes, restoration in 4 hours, and a root cause report).
--
-- AVAILABILITY is measured from the inside, honestly: every running API
-- records once a minute that it is up, as spans of time. A gap between spans
-- is time nobody was serving the council, which is exactly what downtime is.
-- Planned maintenance the council was told about in advance is excluded, as
-- the service levels document says, and nothing else is.
-- =============================================================================

CREATE TABLE IF NOT EXISTS platform.uptime_span (
  id            bigserial PRIMARY KEY,
  host          text NOT NULL,
  build         text,
  started_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_uptime_span_host_seen ON platform.uptime_span (host, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS ix_uptime_span_seen ON platform.uptime_span (last_seen_at);

CREATE TABLE IF NOT EXISTS platform.maintenance_window (
  id           bigserial PRIMARY KEY,
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  reason       text NOT NULL,
  notified_at  timestamptz NOT NULL,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT maintenance_window_order_chk CHECK (ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS platform.incident (
  id             bigserial PRIMARY KEY,
  reference      text NOT NULL UNIQUE,
  priority       text NOT NULL,
  summary        text NOT NULL,
  reported_by    text,
  opened_at      timestamptz NOT NULL DEFAULT now(),
  responded_at   timestamptz,
  restored_at    timestamptz,
  closed_at      timestamptz,
  impact         text,
  root_cause     text,
  resolution     text,
  prevention     text,
  owner_name     text,
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT incident_priority_chk CHECK (priority IN ('P1','P2','P3','P4'))
);
CREATE INDEX IF NOT EXISTS ix_incident_opened ON platform.incident (opened_at DESC);

DROP TRIGGER IF EXISTS trg_audit_maintenance_window ON platform.maintenance_window;
CREATE TRIGGER trg_audit_maintenance_window AFTER INSERT OR UPDATE OR DELETE ON platform.maintenance_window
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');
DROP TRIGGER IF EXISTS trg_audit_incident ON platform.incident;
CREATE TRIGGER trg_audit_incident AFTER INSERT OR UPDATE OR DELETE ON platform.incident
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');

/* Seconds covered by a set of time ranges. */
CREATE OR REPLACE FUNCTION platform.mr_seconds(m tstzmultirange) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(sum(extract(epoch FROM upper(r) - lower(r))), 0)::numeric FROM unnest(coalesce(m, '{}'::tstzmultirange)) r
$$;
