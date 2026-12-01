-- =============================================================================
-- 0487: Multilingual staff and resident apps (build 22).
--
--   i18n_language      the languages a council offers, which are switched on,
--                      which read right to left, and whether a speaker has
--                      reviewed the translations; plus the progress of a
--                      "translate everything now" run
--   i18n_translation   the translation of each phrase of the product's own
--                      wording (apps/api/i18n/catalogue.json), keyed by a hash
--                      of the English. A translation made by the council's AI
--                      provider is 'ai'; one typed by a person is 'manual' and
--                      is never overwritten by the AI
--   preferred_language on a staff member and on a resident's app account, so
--                      the choice follows the person to any device
--
-- Only the product's wording is ever translated. Record data (names,
-- addresses, descriptions) is not in the catalogue and is never sent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.i18n_language (
  code                text PRIMARY KEY,
  name                text NOT NULL,
  native_name         text NOT NULL,
  rtl                 boolean NOT NULL DEFAULT false,
  is_enabled          boolean NOT NULL DEFAULT false,
  sort_order          int NOT NULL DEFAULT 0,
  reviewed_at         timestamptz,
  reviewed_by         uuid,
  prefill_status      text,
  prefill_total       int,
  prefill_done        int,
  prefill_error       text,
  prefill_started_at  timestamptz,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT i18n_language_prefill_chk CHECK (prefill_status IS NULL OR prefill_status IN ('running','done','stopped','failed'))
);
INSERT INTO property.i18n_language (code, name, native_name, rtl, is_enabled, sort_order) VALUES
  ('en', 'English', 'English', false, true, 0),
  ('ar', 'Arabic', 'العربية', true, false, 10),
  ('zh-Hans', 'Chinese (Simplified)', '简体中文', false, false, 20),
  ('zh-Hant', 'Chinese (Traditional)', '繁體中文', false, false, 30),
  ('vi', 'Vietnamese', 'Tiếng Việt', false, false, 40),
  ('el', 'Greek', 'Ελληνικά', false, false, 50),
  ('it', 'Italian', 'Italiano', false, false, 60),
  ('ko', 'Korean', '한국어', false, false, 70),
  ('hi', 'Hindi', 'हिन्दी', false, false, 80),
  ('ne', 'Nepali', 'नेपाली', false, false, 90),
  ('es', 'Spanish', 'Español', false, false, 100)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.i18n_translation (
  lang         text NOT NULL REFERENCES property.i18n_language(code) ON DELETE CASCADE,
  source_hash  text NOT NULL,
  source_text  text NOT NULL,
  translated   text NOT NULL,
  origin       text NOT NULL DEFAULT 'ai',
  reviewed     boolean NOT NULL DEFAULT false,
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lang, source_hash),
  CONSTRAINT i18n_translation_origin_chk CHECK (origin IN ('ai','manual')),
  CONSTRAINT i18n_translation_not_en_chk CHECK (lang <> 'en')
);
CREATE INDEX IF NOT EXISTS ix_i18n_translation_origin ON property.i18n_translation (lang, origin);

ALTER TABLE platform.app_user ADD COLUMN IF NOT EXISTS preferred_language text;
ALTER TABLE property.portal_account ADD COLUMN IF NOT EXISTS preferred_language text;

DROP TRIGGER IF EXISTS trg_audit_i18n_language ON property.i18n_language;
CREATE TRIGGER trg_audit_i18n_language AFTER INSERT OR UPDATE OR DELETE ON property.i18n_language FOR EACH ROW EXECUTE FUNCTION audit.log_change();
