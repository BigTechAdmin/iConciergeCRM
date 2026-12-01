-- =============================================================================
-- 0114_venue_cards.sql — richer venue presentation for the card gallery: a hero
-- photo, a short category/subtitle and activity tags (e.g. Tennis, Netball,
-- Basketball). Idempotent. Also backfills the seeded demo venues so existing
-- installs get sensible card content.
-- =============================================================================

ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS category   text;   -- short subtitle, e.g. 'Court', 'Hall'
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS tags       text;   -- comma-separated activities for the card chips
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS hero_image text;   -- data URL or image URL shown on the card

UPDATE property.venue SET category = 'Hall',        tags = COALESCE(tags, 'Functions,Weddings,Performances') WHERE code = 'VEN_TOWNHALL' AND category IS NULL;
UPDATE property.venue SET category = 'Meeting room', tags = COALESCE(tags, 'Meetings,Workshops,Training')     WHERE code = 'VEN_MEETING'  AND category IS NULL;
