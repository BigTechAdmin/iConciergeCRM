-- =============================================================================
-- 0100_shipped_class_snapshot.sql
--
-- RECORD WHAT THE TEN PUBLISHED AUTHORITIES SAID, ON A FRESH INSTALL.
--
-- Migration 0230 adds `disposal.class.shipped_snapshot` — the class exactly as
-- the load wrote it, kept so that a council override can be shown as an override
-- ("State Archives said 7 years; this council changed it to 12, on 3 March, by
-- G Jean") instead of as an ordinary row nobody can tell from a published one.
--
-- The migration also backfills it, which is right for a council UPGRADING: their
-- classes are already in the register when it runs. It does nothing on a FRESH
-- install, because migrations run before seeds and there are no classes yet —
-- seed 0098 loads all 1,491 of them afterwards.
--
-- So the same statement runs here, after 0098. Both are guarded on
-- `shipped_snapshot IS NULL`, so whichever runs second writes nothing, and
-- neither can overwrite a snapshot the loader has since recorded.
--
-- WHY THE SHIPPED CLASSES MAY BE SNAPSHOTTED FROM THEMSELVES.
-- Seed 0098 is generated from the staged State Archives exports by
-- db/gen-authority-seed.js and is asserted byte-for-byte against them by
-- db/authorityloadtest.js. A class it loaded therefore IS the published class;
-- there is no earlier version for it to differ from.
--
-- A class a council has already edited (`council_edited`) is skipped, so an
-- edited value is never recorded as though the authority had said it. A missing
-- record of the published wording is honest; a wrong one would be read as
-- evidence.
--
-- Idempotent and additive.
-- =============================================================================

UPDATE disposal.class c
   SET shipped_snapshot = disposal.class_published_json(c.id),
       shipped_fingerprint = md5(disposal.class_published_json(c.id)::text)
 WHERE c.shipped_snapshot IS NULL
   AND NOT c.council_edited;
