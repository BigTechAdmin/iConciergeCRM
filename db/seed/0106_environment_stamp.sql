-- =============================================================================
-- 0106_environment_stamp.sql
--
-- STAMP THIS DATABASE WITH THE ENVIRONMENT IT WAS LOADED INTO.
--
-- -----------------------------------------------------------------------------
-- WHAT THIS IS FOR
-- -----------------------------------------------------------------------------
-- LGERP_ENVIRONMENT in local-config.ps1 tells the API SERVER whether it is
-- production or test. That is the source of truth and it deliberately lives
-- outside the database, because a test database is a restored copy of the
-- production one — anything stored inside it is copied along with it, so a
-- database-held flag would arrive at the test install saying "production".
--
-- This stamp is the SECOND OPINION. Outbound sending is permitted only when the
-- server's configuration AND this row both say production, which closes the two
-- mismatches neither can see alone:
--
--   * a production install accidentally pointed at the test database — the
--     server says production, this row says test, nothing is sent;
--   * a test install serving a database restored from production minutes ago,
--     which still carries production's stamp — the server says test, nothing is
--     sent. That is the ordinary state of things between a restore finishing and
--     Refresh-Test re-stamping the copy, and it is precisely when somebody is
--     most likely to open the system and press something.
--
-- The stamp can only ever make the system SAFER. It can turn "send" into "do not
-- send" and never the other way round.
--
-- -----------------------------------------------------------------------------
-- WHERE THE VALUE COMES FROM
-- -----------------------------------------------------------------------------
-- `app.lgerp_environment`, a session setting db/run.js sets from
-- LGERP_ENVIRONMENT before it executes each file. Absent or blank means
-- production — the same asymmetry the API applies, for the same reason: every
-- install that exists today has no LGERP_ENVIRONMENT, and every one of them is
-- real. A system that quietly stops sending is its own disaster.
--
-- -----------------------------------------------------------------------------
-- WHY IT DOES NOT OVERWRITE AN EXISTING STAMP
-- -----------------------------------------------------------------------------
-- Seeds are re-run on every upgrade. If this file re-stamped the database each
-- time, then running `node db/run.js seed` on a test install from a shell that
-- happened not to have LGERP_ENVIRONMENT exported would silently re-label the
-- test database as production — turning the second opinion into a second way to
-- get it wrong. So an existing stamp is left exactly as it is, and changing it
-- is a deliberate act with its own tool: `node db/environment-stamp.js`.
-- =============================================================================

DO $$
DECLARE
  v_raw text := COALESCE(current_setting('app.lgerp_environment', true), '');
  v_env text;
BEGIN
  -- Already stamped: leave it alone. See the header.
  IF EXISTS (SELECT 1 FROM platform.environment_stamp WHERE superseded_at IS NULL) THEN
    RETURN;
  END IF;

  -- Normalise exactly as apps/api/src/config/environment.ts does, so the two
  -- can never disagree about what the operator typed. Anything that is not a
  -- recognised production word is a NON-production environment keeping its own
  -- name ('test', 'training', 'uat'): guessing "production" on a typo is the
  -- guess that emails four thousand residents.
  v_env := regexp_replace(lower(btrim(v_raw)), '[^a-z0-9 _-]', '', 'g');
  v_env := btrim(regexp_replace(v_env, '\s+', ' ', 'g'));
  IF v_env = '' OR v_env IN ('production', 'prod', 'prd', 'live') THEN
    v_env := 'production';
  END IF;
  v_env := left(v_env, 32);

  INSERT INTO platform.environment_stamp (environment, stamped_by, note)
  VALUES (
    v_env,
    'seed 0106',
    CASE WHEN v_env = 'production'
      THEN 'Stamped at install. Nothing set LGERP_ENVIRONMENT, or it named production.'
      ELSE 'Stamped at install from LGERP_ENVIRONMENT. Outbound sending is blocked in this environment.'
    END);
END $$;
