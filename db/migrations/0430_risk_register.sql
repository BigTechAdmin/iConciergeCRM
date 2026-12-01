/* =============================================================================
 * 0430 THE ORGANISATIONAL AND OPERATIONAL RISK REGISTER (WP09.03)
 *
 * Identification, assessment, treatment and monitoring of risk, in the shape
 * AS ISO 31000 describes:
 *   IDENTIFY   a risk, its causes and what would follow, its category, the
 *              team it sits with and the person who owns it;
 *   ASSESS     likelihood and consequence on five point scales, before the
 *              existing controls (inherent), with them (residual), and where
 *              the council intends to get it to (target);
 *   TREAT      actions with an owner, a due date and a status;
 *   MONITOR    a review on a cycle, each review recorded with the rating it
 *              found, and a risk above the council's appetite for its category
 *              drawn out.
 * The five by five matrix and its four bands (low 1 to 4, medium 5 to 9, high
 * 10 to 14, extreme 15 to 25) are a proposal for the council to confirm
 * against its own risk management framework. The appetite for each category
 * is the council's, and is not set until the council sets it.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.risk (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  risk_number         text UNIQUE NOT NULL,
  title               text NOT NULL,
  description         text,
  causes              text,
  consequences        text,
  category            text NOT NULL,
  risk_level          text NOT NULL DEFAULT 'operational' CHECK (risk_level IN ('organisational','operational')),
  org_unit_id         uuid REFERENCES property.org_unit(id) ON DELETE SET NULL,
  owner_user_id       uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  inherent_likelihood int NOT NULL CHECK (inherent_likelihood BETWEEN 1 AND 5),
  inherent_consequence int NOT NULL CHECK (inherent_consequence BETWEEN 1 AND 5),
  existing_controls   text,
  control_effectiveness text CHECK (control_effectiveness IN ('effective','partly_effective','ineffective')),
  residual_likelihood int NOT NULL CHECK (residual_likelihood BETWEEN 1 AND 5),
  residual_consequence int NOT NULL CHECK (residual_consequence BETWEEN 1 AND 5),
  target_likelihood   int CHECK (target_likelihood BETWEEN 1 AND 5),
  target_consequence  int CHECK (target_consequence BETWEEN 1 AND 5),
  review_months       int NOT NULL DEFAULT 6 CHECK (review_months BETWEEN 1 AND 36),
  next_review_on      date,
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_reason       text,
  created_by          uuid,
  updated_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT risk_category_chk CHECK (category IN ('strategic','operational','financial','compliance','reputational','whs','environmental','technology','project','service_delivery')),
  CONSTRAINT risk_target_pair_chk CHECK ((target_likelihood IS NULL) = (target_consequence IS NULL)),
  CONSTRAINT risk_closed_chk CHECK (status <> 'closed' OR closed_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ix_risk_status ON property.risk (status, next_review_on);

CREATE TABLE IF NOT EXISTS property.risk_treatment (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  risk_id       uuid NOT NULL REFERENCES property.risk(id) ON DELETE CASCADE,
  action        text NOT NULL,
  owner_user_id uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  due_on        date,
  status        text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','done','cancelled')),
  completed_on  date,
  notes         text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT risk_treatment_done_chk CHECK (status <> 'done' OR completed_on IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ix_risk_treatment_risk ON property.risk_treatment (risk_id);

CREATE TABLE IF NOT EXISTS property.risk_review (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  risk_id              uuid NOT NULL REFERENCES property.risk(id) ON DELETE CASCADE,
  reviewed_on          date NOT NULL,
  reviewed_by          uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  residual_likelihood  int NOT NULL CHECK (residual_likelihood BETWEEN 1 AND 5),
  residual_consequence int NOT NULL CHECK (residual_consequence BETWEEN 1 AND 5),
  control_effectiveness text CHECK (control_effectiveness IN ('effective','partly_effective','ineffective')),
  comment              text NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_risk_review_risk ON property.risk_review (risk_id, reviewed_on DESC);

/* The council's appetite: the highest band it will accept, by category. */
CREATE TABLE IF NOT EXISTS property.risk_appetite (
  category    text PRIMARY KEY,
  max_band    text NOT NULL CHECK (max_band IN ('low','medium','high','extreme')),
  statement   text,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('RISK_NUMBER', 'Risk register number', 'RSK', 1, 4)
ON CONFLICT (code) DO NOTHING;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['risk','risk_treatment','risk_review','risk_appetite'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
