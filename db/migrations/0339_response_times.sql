-- =============================================================================
-- 0339  RESPONSE TIMES, KEPT BY THE HOUR
--
-- Requirements list v0.1: WF-H4 (measured response times for common staff
-- transactions, target under 3 seconds) and BR-E10 (portal calendar load
-- time at the 95th percentile, reported monthly).
--
-- Every request is already timed into fixed buckets for /metrics. Those live
-- in memory and are gone at a restart. Every few minutes the API now adds
-- what it has timed since last time into this table, one row per route per
-- hour, so System Health can report a month, and a month survives restarts.
--
-- The buckets are the /metrics ones (upper bounds in milliseconds: 5, 10, 25,
-- 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, then everything over).
-- A percentile read from them is "at or under" the bucket it falls in, which
-- is what the report says.
-- =============================================================================

CREATE TABLE IF NOT EXISTS platform.response_time_hour (
  hour      timestamptz NOT NULL,
  host      text NOT NULL,
  route     text NOT NULL,
  count     integer NOT NULL DEFAULT 0,
  errors    integer NOT NULL DEFAULT 0,
  total_ms  bigint NOT NULL DEFAULT 0,
  max_ms    integer NOT NULL DEFAULT 0,
  buckets   integer[] NOT NULL,
  PRIMARY KEY (hour, host, route),
  CONSTRAINT response_time_hour_buckets_chk CHECK (cardinality(buckets) = 13)
);
CREATE INDEX IF NOT EXISTS idx_response_time_hour_route ON platform.response_time_hour (route, hour);
