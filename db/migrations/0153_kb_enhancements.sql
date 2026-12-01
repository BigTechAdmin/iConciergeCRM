-- =============================================================================
-- 0153_kb_enhancements.sql — Knowledge Base: sub-categories, author, review date.
--
-- Brings article creation to parity with the legacy product: a two-level
-- Category → Sub-category structure, an explicit Author, and a review date for
-- content governance (so articles can be flagged when they're due to be
-- re-checked). The "Website URL" is the existing source_url column, now editable
-- on the form.
-- =============================================================================

-- Sub-categories: a category can have a parent (Animals → Bees).
ALTER TABLE property.kb_category
  ADD COLUMN IF NOT EXISTS parent_id uuid REFERENCES property.kb_category(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_kb_category_parent ON property.kb_category (parent_id);

-- Author + review date on the article.
ALTER TABLE property.kb_article
  ADD COLUMN IF NOT EXISTS author_user_id uuid REFERENCES platform.app_user(id) ON DELETE SET NULL;
ALTER TABLE property.kb_article
  ADD COLUMN IF NOT EXISTS review_date date;
CREATE INDEX IF NOT EXISTS idx_kb_article_review ON property.kb_article (review_date) WHERE review_date IS NOT NULL;
