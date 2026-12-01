-- =============================================================================
-- 0201_council_brand_logo.sql
--
-- Somewhere for a council's LOGO to live, so that uploading one is a thing a
-- council officer does in a screen rather than a thing an administrator does
-- with a file manager.
--
-- ---- Why not property.attachment --------------------------------------------
-- The generic attachment table is keyed (entity_code, record_id) against a
-- BUSINESS RECORD, and every route that serves from it authorises against the
-- owning module's permission — `rates.view`, `planning.view`, and so on. The
-- logo has no owning module and, more to the point, has to be served to a
-- SIGNED-OUT page: the resident sign-in screen is the most brand-visible surface
-- in the product and by definition has no session. Bending the attachment
-- controller into serving one row anonymously would put an unauthenticated door
-- on the table that also holds hardship applications and Centrelink income
-- statements. A council's logo is a different KIND of thing from a resident's
-- document, so it gets a different table.
--
-- ---- Why the bytes are in the database and not in settings ------------------
-- `platform.council.settings` is read on nearly every request, cached in the
-- COUNCIL namespace, and deliberately REDACTED out of the audit trail (see
-- 0200). Putting a megabyte of base64 in it would put a megabyte through every
-- one of those paths to serve an image a handful of times a day. The settings
-- blob keeps only the POINTER — `settings->'brand'->>'logo'` — and the bytes
-- live here.
--
-- ---- Why there is a version column ------------------------------------------
-- The logo is served to two static front ends on other origins, from a URL that
-- has to be cacheable (it is on the first paint of the sign-in screen) and yet
-- must change the moment a council replaces it. A monotonic version is what lets
-- the URL carry `?v=3`: the bytes can then be cached hard, and a new upload is a
-- new URL rather than a cache a council cannot clear from their side.
--
-- One row per council database, keyed by the council row, so replacing a logo is
-- an upsert and there is never a set of orphaned old ones to reap.
--
-- Additive and idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS platform.council_logo (
    council_id    uuid PRIMARY KEY REFERENCES platform.council(id) ON DELETE CASCADE,
    file_name     text        NOT NULL,
    mime_type     text        NOT NULL,
    byte_size     bigint      NOT NULL,
    -- sha-256 of the bytes. Doubles as the ETag, so a browser that already has
    -- this exact image is answered 304 rather than re-sent it.
    checksum_sha256 text      NOT NULL,
    content       bytea       NOT NULL,
    -- Bumped on every replacement; the number in the ?v= on the served URL.
    version       integer     NOT NULL DEFAULT 1,
    uploaded_by   uuid        REFERENCES platform.app_user(id),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

-- The bytes are checked by magic number before they get here (see
-- apps/api/src/common/image-magic.ts): an SVG is an XML document that may carry
-- <script>, and this image is served inline, from the API's own origin, to a
-- page that has no session. The constraint restates the rule at the table, so a
-- future writer that skips the service cannot store one anyway.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'council_logo_raster_ck') THEN
    ALTER TABLE platform.council_logo
      ADD CONSTRAINT council_logo_raster_ck
      CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')
             AND byte_size > 0 AND byte_size <= 1048576);
  END IF;
END $$;
