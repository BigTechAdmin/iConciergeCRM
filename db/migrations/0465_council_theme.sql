-- =============================================================================
-- 0465_council_theme.sql (Styling Migration R2 and R5, 9 November)
--
-- The council's theme: one versioned document that styles the staff app and
-- the resident app, edited under Administration, Council Identity, Appearance.
--
-- Every change is HELD. A version moves draft -> in_test -> approved ->
-- published, and nothing reaches staff or residents until it is published.
-- The person who approves is never the person who wrote it (enforced in the
-- service and again here). A published version is never edited: it is kept,
-- numbered, with who wrote it, who approved it, when and why, and any earlier
-- one can be restored in one step. With no published version both apps use
-- the defaults they shipped with, which is every installation today.
--
-- Add-only. Nothing existing is touched.
-- =============================================================================

CREATE TABLE IF NOT EXISTS platform.theme_version (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version          int,                                   -- numbered on publish
  stage            text NOT NULL DEFAULT 'draft'
                   CHECK (stage IN ('draft', 'in_test', 'approved', 'published', 'superseded', 'withdrawn')),
  schema_version   int  NOT NULL DEFAULT 1,
  tokens           jsonb NOT NULL DEFAULT '{}'::jsonb,    -- { staff: {...}, resident: {...} }, changes only
  reason           text,
  validation       jsonb,
  regression       jsonb,                                 -- the visual regression report, and what the approver accepted
  restored_from    uuid REFERENCES platform.theme_version(id),
  author_id        uuid,
  author_name      text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  submitted_at     timestamptz,
  approver_id      uuid,
  approver_name    text,
  approved_at      timestamptz,
  published_by     uuid,
  published_by_name text,
  published_at     timestamptz,
  CONSTRAINT theme_version_approver_not_author CHECK (approver_id IS NULL OR author_id IS NULL OR approver_id <> author_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_theme_version_one_published ON platform.theme_version ((stage)) WHERE stage = 'published';
CREATE UNIQUE INDEX IF NOT EXISTS uq_theme_version_number ON platform.theme_version (version) WHERE version IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_theme_version_stage ON platform.theme_version (stage, created_at DESC);

-- Each stage change, so the history says who moved it and when, not only where it is now.
CREATE TABLE IF NOT EXISTS platform.theme_version_event (
  id          bigserial PRIMARY KEY,
  version_id  uuid NOT NULL REFERENCES platform.theme_version(id),
  action      text NOT NULL,
  from_stage  text,
  to_stage    text,
  note        text,
  user_id     uuid,
  user_name   text,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_theme_version_event_version ON platform.theme_version_event (version_id, at);
