-- =============================================================================
-- 0491: The model that reads photos (build 28).
--
-- A council's AI Intake Settings name one model for reading text. Not every
-- model can read an image (a text-only model refuses one), so reading a report
-- from a photo can use a model of its own. Blank means: the same model, unless
-- that model is known not to read images, in which case the product uses a
-- current one from the same provider. Add-only, idempotent.
-- =============================================================================
ALTER TABLE property.sr_ai_config ADD COLUMN IF NOT EXISTS photo_model text;
