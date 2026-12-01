-- Per-request-type duplicate-detection window.
--
-- How long an existing OPEN request of the same type at the same/nearby location
-- should suppress a duplicate: a pothole might reasonably stay open for weeks, but
-- a missed bin is only relevant for a day or two. NULL = use the system default.
ALTER TABLE property.sr_request_type
  ADD COLUMN IF NOT EXISTS duplicate_window_days integer;

-- Sensible starting values for the seeded waste/short-lived types (admins can change).
UPDATE property.sr_request_type
   SET duplicate_window_days = 2
 WHERE duplicate_window_days IS NULL
   AND (lower(name) LIKE '%missed%bin%' OR lower(name) LIKE '%missed%collection%'
        OR lower(name) LIKE '%bin%not%collected%');
