-- =============================================================================
-- 0125_portal_sr_feedback.sql — Resident app: richer service-request journey.
--
--   Adds what the customer native app needs on top of the existing Service
--   Request module (which already has customer-visible comments + attachments):
--     * a two-part satisfaction survey the resident fills in once a request is
--       finalised (service score + app-ease score, both 0–10, plus a
--       "contact me" flag) — kept ALONGSIDE the existing 1–5 `rating` so staff
--       reporting is unaffected (the portal also back-fills `rating`);
--     * an `author_kind` on comments so the app can show who said what — a
--       resident's own comment under their name, and any staff/public reply as
--       "Digital City Council" (never an individual officer's name).
--
--   Purely additive — nothing existing changes behaviour.
-- =============================================================================

ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS rating_service  int,      -- "How satisfied with the service?" 0–10
  ADD COLUMN IF NOT EXISTS rating_app      int,      -- "Is the app easy to use?"          0–10
  ADD COLUMN IF NOT EXISTS rating_contact  boolean;  -- would like to be contacted about the feedback

ALTER TABLE property.sr_comment
  ADD COLUMN IF NOT EXISTS author_kind text NOT NULL DEFAULT 'staff';  -- staff | customer | system
