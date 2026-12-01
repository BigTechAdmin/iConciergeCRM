-- ============================================================================
-- A LOW-CODE SCREEN SAYS WHETHER A RESIDENT MAY SEE IT.
--
-- meta.screen had no audience column, and the resident portal served every
-- published, active screen:
--
--   GET  /api/portal/screens          -> LowcodeService.publishedList
--   GET  /api/portal/screens/:key     -> LowcodeService.published
--   POST /api/portal/screens/:key/submit -> LowcodeService.submit
--
-- whose only predicate is `s.is_active` and `v.state='published'`. So an
-- administrator who built an INTERNAL screen in the Screen Builder and
-- published it had its full layout, field labels, dropdown options and
-- conditional rules served to every signed-in resident, and a resident could
-- POST a submission into that screen's inbox. `screen_type` allows 'dashboard',
-- 'list', 'kanban', 'search' and 'detail', which are staff shapes and were all
-- equally reachable.
--
-- This is the same delegation defect PortalService.serviceRequestTypes
-- documents at length and defends against, one module over: handing a resident
-- whatever the staff service returned. The staff runtime is permission-gated on
-- `lowcode.run`; the resident one was gated only on the council_forms module
-- switch, which is a different question ("does this council use forms") than
-- the one that needed asking ("is THIS form for residents").
--
-- THE BACKFILL IS DELIBERATELY NARROW. New screens default to false, which is
-- the safe direction and the one this codebase now uses everywhere for a
-- visibility flag. Existing screens are set true only where screen_type='form',
-- because a form is the only shape the resident app can actually render, so
-- that preserves exactly what a council's residents can use today while closing
-- the dashboard, list, kanban, search and detail exposure immediately. An
-- administrator who wants one of those published to residents ticks the box,
-- which is the point: it becomes a decision somebody took.
-- ============================================================================

ALTER TABLE meta.screen
  ADD COLUMN IF NOT EXISTS resident_facing boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN meta.screen.resident_facing IS
  'Whether the resident app may list, render and submit this screen. Defaults to false: a screen is internal unless somebody says otherwise.';

UPDATE meta.screen SET resident_facing = true WHERE screen_type = 'form';
