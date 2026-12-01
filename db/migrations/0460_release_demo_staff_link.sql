-- 0460_release_demo_staff_link.sql
-- Idempotent. Changes one link at most; no row or column is removed.
--
-- =============================================================================
-- MY WORKSPACE SHOWED TOMAS LEUNG (crm-2026-11-06a)
--
-- The demonstration data links the demo administrator's sign-in to the demo
-- employee Tomas Leung (E0110), so My Workspace shows his payslips, leave and
-- roster. A council database that was loaded with the demonstration data kept
-- that link, and Gloria's own sign-in showed Tomas Leung. Build 05c added the
-- screen to change it (Administration > Users & Roles > Edit user > Staff
-- record); this releases the demonstration link without anybody having to
-- find that screen.
--
-- 1. The demo employee E0110 Tomas Leung is unlinked from any sign-in that is
--    not his own (a sign-in whose name is not Tomas Leung). Only that one demo
--    record is touched. A real staff link is never changed here.
-- 2. A sign-in left with no staff record is then linked to the one current,
--    unlinked employee whose email address is the same as the sign-in's, when
--    there is exactly one. Otherwise it stays unlinked, My Workspace says so,
--    and an administrator links it on the Staff record screen.
--
-- Run on a fresh demonstration install, the seed that follows links the demo
-- administrator to E0110 again, as the demonstration is meant to show.
-- =============================================================================

-- One statement, so it needs no temporary table and runs the same inside or
-- outside a transaction. The final UPDATE reads the table as it was before the
-- statement began, which is why its last check ignores the E0110 link that the
-- first part is releasing.
WITH released AS (
  UPDATE property.employee e
     SET app_user_id = NULL
    FROM platform.app_user u
   WHERE e.app_user_id = u.id
     AND e.employee_number = 'E0110'
     AND lower(e.first_name) = 'tomas' AND lower(e.last_name) = 'leung'
     AND lower(trim(u.display_name)) <> 'tomas leung'
  RETURNING u.id AS user_id, u.email::text AS user_email
),
own AS (
  SELECT r.user_id, (array_agg(e.id))[1] AS employee_id
    FROM released r
    JOIN property.employee e
      ON lower(e.email) = lower(r.user_email)
     AND e.status <> 'terminated'
     AND e.app_user_id IS NULL
     AND e.employee_number <> 'E0110'
   GROUP BY r.user_id
  HAVING count(*) = 1
)
UPDATE property.employee e
   SET app_user_id = own.user_id
  FROM own
 WHERE e.id = own.employee_id
   AND NOT EXISTS (SELECT 1 FROM property.employee x
                    WHERE x.app_user_id = own.user_id AND x.employee_number <> 'E0110');
