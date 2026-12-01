-- =============================================================================
-- 0197_sr_attachment_thumbnail.sql
--
-- A small, list-sized copy of a resident's photo, stored beside the photo.
--
-- Why: the resident "My Service Requests" list draws a 76-pixel square on each
-- card. It got it by inlining the stored photo into the JSON as a base64 data
-- URL, and only when the photo was under 128 KB — because inlining a 4 MB phone
-- photo across a list of twenty rows is tens of megabytes of response, built in
-- the API's memory, on the most-visited screen in the product. Every photo
-- actually taken on a phone is 2–5 MB, so the cap meant essentially no real
-- upload ever produced a thumbnail and the card was blank.
--
-- The card can fall back to the short-lived signed photo URL, and now does — but
-- a fallback alone means twenty rows pull twenty full-size originals over a
-- resident's mobile data to draw twenty small squares, which is the very cost
-- the inline cap existed to prevent. So a thumbnail is made ONCE, at upload
-- time, and kept here.
--
-- Made how, with no image library (LGERP ships offline and refuses native
-- dependencies): the thumbnail is either the one the camera already embedded in
-- the JPEG's EXIF block — lifted out by byte parsing, see
-- apps/api/src/portal/image-thumbnail.ts — or, when the original is already
-- small enough to serve as its own thumbnail, a copy of it. Where neither
-- applies these columns stay NULL and the client falls back to the signed URL,
-- which is why this migration needs no backfill: every existing row keeps
-- rendering exactly as it does today, and gains a thumbnail if the photo is ever
-- re-uploaded.
--
-- The bytes live in the DATABASE even when the original is in object storage.
-- That is deliberate: a thumbnail is a few kilobytes, and the whole point is a
-- list that renders in one query — putting them in the object store would mean
-- one round trip per card, which is the problem again in a different costume.
--
-- Additive and idempotent.
-- =============================================================================

ALTER TABLE property.sr_attachment
  ADD COLUMN IF NOT EXISTS thumb_data         bytea,
  ADD COLUMN IF NOT EXISTS thumb_content_type text,
  -- 'exif'  — lifted out of the photo's own EXIF block
  -- 'original' — the upload was already thumbnail-sized and is its own thumbnail
  -- Recorded so a support question ("why does this card look different?") is
  -- answerable from the row rather than by re-deriving it from the bytes.
  ADD COLUMN IF NOT EXISTS thumb_source       text;

-- The invariant that matters: a thumbnail is SMALL. Without this a bug in the
-- extractor — or a future caller that stores the original by mistake — would
-- quietly put a second full-size copy of every photo in the busiest table in the
-- system, and the symptom would be a backup window that grew for no visible
-- reason months later. 64 KB is the same ceiling the extractor enforces; the
-- database is where it is worth also being true.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sr_attachment_thumb_ck') THEN
    ALTER TABLE property.sr_attachment
      ADD CONSTRAINT sr_attachment_thumb_ck CHECK (
        thumb_data IS NULL OR (octet_length(thumb_data) <= 65536 AND thumb_content_type IS NOT NULL)
      );
  END IF;
END $$;
