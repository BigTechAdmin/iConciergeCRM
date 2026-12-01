-- =============================================================================
-- 0361  THE LANDGATE VALUATION ROLL, RECONCILED, AND VALUATION REVIEWS
--
-- Requirements list v0.1, Release 2, M06 WP01.15 (import the Landgate roll and
-- reconcile it against current values, flagging changes, with a valuation
-- change report), WP01.24 (valuation reports), WP01.16 (valuation review from
-- UV to GRV with the interim rate) and WP01.09 (interim rates calculated from
-- the new valuation, and back-rating into earlier years).
--
-- AN IMPORT IS STAGED BEFORE IT CHANGES ANYTHING. Each line of the roll is
-- matched to a property (by Landgate's valuation number, or the assessment
-- number where the roll carries it) and compared with the property's current
-- GRV or UV: changed, unchanged, a first valuation, or unmatched. The officer
-- reads the reconciliation and the change report, then applies it. Applying
-- records the new valuations and, where asked, raises the interim rates.
--
-- A REVIEW records an assessment moving from one rating category or basis to
-- another (UV to GRV when rural land is subdivided, for example) and the
-- interim it raised.
-- =============================================================================
ALTER TABLE property.property
  ADD COLUMN IF NOT EXISTS landgate_valuation_number text;
CREATE INDEX IF NOT EXISTS idx_property_landgate_valno ON property.property (landgate_valuation_number) WHERE landgate_valuation_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS property.valuation_roll_import (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  imported_at     timestamptz NOT NULL DEFAULT now(),
  imported_by     uuid,
  file_name       text,
  effective_date  date NOT NULL,
  status          text NOT NULL DEFAULT 'staged',
  rows            int NOT NULL DEFAULT 0,
  changed         int NOT NULL DEFAULT 0,
  unchanged       int NOT NULL DEFAULT 0,
  first_valuation int NOT NULL DEFAULT 0,
  unmatched       int NOT NULL DEFAULT 0,
  applied_at      timestamptz,
  applied_by      uuid,
  interim_total   numeric,
  CONSTRAINT valuation_roll_status_chk CHECK (status IN ('staged', 'applied', 'discarded'))
);

CREATE TABLE IF NOT EXISTS property.valuation_roll_line (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id        uuid NOT NULL REFERENCES property.valuation_roll_import(id) ON DELETE CASCADE,
  line_no          int NOT NULL,
  valuation_number text,
  assessment_ref   text,
  address          text,
  basis            text NOT NULL,
  new_value        numeric NOT NULL,
  old_value        numeric,
  property_id      uuid REFERENCES property.property(id) ON DELETE SET NULL,
  assessment_id    uuid REFERENCES property.rate_assessment(id) ON DELETE SET NULL,
  match_status     text NOT NULL,
  change_pct       numeric,
  interim_amount   numeric,
  CONSTRAINT valuation_roll_basis_chk CHECK (basis IN ('grv', 'uv')),
  CONSTRAINT valuation_roll_match_chk CHECK (match_status IN ('changed', 'unchanged', 'first', 'unmatched')),
  CONSTRAINT uq_valuation_roll_line UNIQUE (import_id, line_no)
);
CREATE INDEX IF NOT EXISTS idx_valuation_roll_line_status ON property.valuation_roll_line (import_id, match_status);

CREATE TABLE IF NOT EXISTS property.valuation_review (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id     uuid NOT NULL REFERENCES property.rate_assessment(id),
  effective_date    date NOT NULL,
  from_category_id  uuid REFERENCES property.rating_category(id),
  to_category_id    uuid REFERENCES property.rating_category(id),
  from_basis        text,
  to_basis          text,
  new_value         numeric,
  reason            text,
  interim_total     numeric NOT NULL DEFAULT 0,
  notice_id         uuid REFERENCES property.rate_notice(id) ON DELETE SET NULL,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_valuation_review_asmt ON property.valuation_review (assessment_id);

DROP TRIGGER IF EXISTS trg_audit_valuation_roll_import ON property.valuation_roll_import;
CREATE TRIGGER trg_audit_valuation_roll_import AFTER INSERT OR UPDATE OR DELETE ON property.valuation_roll_import FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_valuation_review ON property.valuation_review;
CREATE TRIGGER trg_audit_valuation_review AFTER INSERT OR UPDATE OR DELETE ON property.valuation_review FOR EACH ROW EXECUTE FUNCTION audit.log_change();
