-- =============================================================================
-- 0178_portal_feedback.sql — resident app feedback (the "About" screen).
--
-- Lets a resident send feedback about the app itself (a rating + a message) from
-- the About page. Stored per-council and attributed to the signed-in resident so
-- staff can follow up. This is app feedback, distinct from the per-request
-- satisfaction rating on a finalised service request. Audited, idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.portal_feedback (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   uuid REFERENCES property.portal_account(id) ON DELETE SET NULL,
  customer_id  uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  rating       int,                          -- 1..5 (optional)
  category     text,                          -- suggestion | problem | compliment | other
  message      text NOT NULL,
  app_version  text,
  status       text NOT NULL DEFAULT 'new',   -- new | reviewed
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT portal_feedback_rating_chk CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
  CONSTRAINT portal_feedback_cat_chk CHECK (category IS NULL OR category IN ('suggestion','problem','compliment','other'))
);
CREATE INDEX IF NOT EXISTS idx_portal_feedback_customer ON property.portal_feedback (customer_id);
CREATE INDEX IF NOT EXISTS idx_portal_feedback_created ON property.portal_feedback (created_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_portal_feedback_ts') THEN
    CREATE TRIGGER trg_portal_feedback_ts    BEFORE INSERT OR UPDATE ON property.portal_feedback FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_audit_portal_feedback') THEN
    CREATE TRIGGER trg_audit_portal_feedback AFTER INSERT OR UPDATE OR DELETE ON property.portal_feedback FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
END $$;
