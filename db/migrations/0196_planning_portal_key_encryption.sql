-- =============================================================================
-- 0196_planning_portal_key_encryption.sql
--
-- A SIXTH secret was still stored in clear text: the NSW Planning Portal API
-- key, in property.planning_portal_config.api_key.
--
-- Migration 0195 sealed five (the OIDC client secret, every staff TOTP seed, the
-- SMTP password and Graph client secret, the AI provider key and the VAPID
-- private key). This one was missed, and it belongs in the same set for the same
-- reason: Backup.bat writes an unencrypted pg_dump into .\backups fourteen times
-- over, so "somebody with a database dump" is really "somebody who can read a
-- folder". A Planning Portal key in that dump can lodge and amend development
-- applications in the council's name.
--
-- WHY THIS FILE DOES NOT ENCRYPT ANYTHING
-- -----------------------------------------------------------------------------
-- Same reason 0195 did not: the encryption key is deliberately NOT in this
-- database. That is the entire control — a key stored beside the ciphertext
-- protects nothing from the dump it is sitting in. The conversion is done by the
-- API (apps/api/src/identity/secret-store.ts) under an advisory lock, in one
-- transaction, before any protected value can be read.
--
-- WHAT THIS FILE ACTUALLY DOES, AND WHY IT IS NEEDED AT ALL
-- -----------------------------------------------------------------------------
-- The conversion is a ONE-TIME sweep, stamped by platform.secret_state.
-- migrated_at, and afterwards the reader is deliberately STRICT: a value that is
-- not in envelope form is an error rather than a silent fallback to plaintext.
-- That is what makes the door one-way.
--
-- It also means a secret DECLARED AFTER a council has already run the sweep
-- would never be converted — migrated_at is set, so the sweep never runs again —
-- and would then be read strictly, i.e. reported as unreadable forever. A fresh
-- install is fine (the sweep has not run and will pick up all six); an UPGRADE
-- from the previous build is not.
--
-- So this clears the marker, and the sweep runs once more. That is safe because
-- the sweep is idempotent by construction: it skips any value that is already in
-- envelope form (SecretVault.isSealed) and seals only what is still plaintext.
-- Nothing already protected is touched, re-sealed or made unreadable, and the
-- five from 0195 are simply walked past.
--
-- The reset is CONDITIONAL — it happens only where there is genuinely an
-- unsealed Planning Portal key to convert — so:
--   * a fresh install, where migrated_at is already NULL, is untouched;
--   * a council that never enabled the Portal integration is untouched;
--   * running migrations again after the conversion is a no-op, because the key
--     now starts with 'lgs1.' and the EXISTS below finds nothing.
-- Clearing the marker unconditionally would also have worked, but it would have
-- meant every council re-taking an advisory lock and re-walking every app_user
-- row on the next upgrade, for nothing.
--
-- NOTHING BREAKS IF THE SWEEP CANNOT RUN
-- -----------------------------------------------------------------------------
-- Between this migration and the first API request, the key is exactly what it
-- was: plaintext, readable, working. The marker being NULL means "not converted
-- yet", which is a state the reader already handles by returning the stored
-- value as-is. There is no window in which some values are sealed and some are
-- not from any reader's point of view, because the only way to observe one is
-- through secret-store.ts, which takes the lock first.
--
-- Idempotent and council-agnostic, like every migration here.
-- =============================================================================

DO $$
BEGIN
  -- Both tables are created by earlier migrations that always run (0080 for the
  -- planning config, 0195 for the marker), but a to_regclass guard costs nothing
  -- and keeps this file safe to run against a partially built schema — which is
  -- what a support engineer will do when they are trying to repair one.
  IF to_regclass('platform.secret_state') IS NULL
     OR to_regclass('property.planning_portal_config') IS NULL THEN
    RETURN;
  END IF;

  UPDATE platform.secret_state s
     SET migrated_at = NULL
   WHERE s.id = 1
     AND s.migrated_at IS NOT NULL
     AND EXISTS (
           SELECT 1 FROM property.planning_portal_config c
            WHERE c.api_key IS NOT NULL
              AND c.api_key <> ''
              -- Anything the application sealed starts with the envelope version
              -- prefix. A key that does not is one that predates this change (or
              -- was written straight into the database behind the application's
              -- back, which is the other thing the strict reader exists to
              -- surface).
              AND c.api_key NOT LIKE 'lgs1.%');

  IF FOUND THEN
    RAISE NOTICE 'The NSW Planning Portal API key is still stored in clear text; the encryption sweep will re-run on the next API start and seal it.';
  END IF;
END $$;

COMMENT ON COLUMN property.planning_portal_config.api_key IS
  'NSW Planning Portal API key, encrypted at rest (lgs1 envelope, AES-256-GCM, bound to this row by AAD). Never write this column directly — the key that opens it is outside the database and the reader treats a plaintext value as an error. Go through PlanningService.savePortalConfig / portalApiKey.';
