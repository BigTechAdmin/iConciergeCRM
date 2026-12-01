-- =============================================================================
-- 0511  Build 50 (Changes v13)
--
--   1. THE FOUR-PART ACCOUNT NUMBER. Cost Centre - Natural Account - Project -
--      Sub Project, each four digits (9999-9999-9999-9999). The first two are
--      required; a blank Project or Sub Project is 0000.
--        * Cost centre codes become numeric. A non-numeric code is renumbered
--          and kept as legacy_code, and every text copy of it (employees,
--          payslips, purchasing cards, timesheets, the Org Structure) follows.
--        * Every Org Structure unit that carries a cost centre number gets
--          that cost centre in the ledger, linked to the unit, so a manager's
--          budget follows their place in the structure.
--        * gl_project and gl_sub_project, and project / sub project columns on
--          every line that is coded to the ledger.
--   2. BUDGET VARIATIONS. A change to an adopted budget asked for at a
--      monthly, quarterly or annual review, approved through the Org Structure
--      by the manager of the cost centre's unit.
--   3. DATA MIGRATION. A load is accepted (kept) or rewound (undone) by the
--      operator once they have seen its results.
--
-- Nothing is dropped or deleted. Renumbering is UPDATE only.
-- =============================================================================

ALTER TABLE property.gl_cost_centre ADD COLUMN IF NOT EXISTS legacy_code text;
ALTER TABLE property.gl_cost_centre ADD COLUMN IF NOT EXISTS org_unit_id uuid REFERENCES property.org_unit(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS gl_cost_centre_org_unit_idx ON property.gl_cost_centre (org_unit_id);

/* Every unit in the Org Structure with a numeric cost centre gets it in the
   ledger. Called here for a council that already has a structure, and again by
   the seed for one whose structure is loaded after the migrations. */
CREATE OR REPLACE FUNCTION property.gl_cost_centres_from_org_units() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE r record; n integer := 0; so integer;
BEGIN
  SELECT COALESCE(max(sort_order), 0) INTO so FROM property.gl_cost_centre;
  FOR r IN SELECT o.id, o.name, lpad(btrim(o.cost_centre), 4, '0') AS cc,
                  CASE WHEN o.kind IN ('executive','directorate') THEN 'directorate' WHEN o.kind IN ('branch','department') THEN 'service_area' ELSE 'cost_centre' END AS lvl
             FROM property.org_unit o
            WHERE btrim(COALESCE(o.cost_centre, '')) ~ '^[0-9]{1,4}$' AND o.is_active
            ORDER BY o.sort_order, o.code LOOP
    IF NOT EXISTS (SELECT 1 FROM property.gl_cost_centre WHERE code = r.cc) THEN
      so := so + 10;
      INSERT INTO property.gl_cost_centre (code, name, kind, is_active, sort_order, level, org_unit_id)
      VALUES (r.cc, r.name, 'function', true, so, r.lvl, r.id);
      n := n + 1;
    ELSE
      UPDATE property.gl_cost_centre SET org_unit_id = r.id WHERE code = r.cc AND org_unit_id IS NULL;
    END IF;
  END LOOP;
  /* The ledger's hierarchy follows the structure where nobody has set one. */
  UPDATE property.gl_cost_centre c SET parent_id = pc.id
    FROM property.org_unit o JOIN property.gl_cost_centre pc ON pc.org_unit_id = o.parent_id
   WHERE c.org_unit_id = o.id AND c.parent_id IS NULL AND pc.id <> c.id;
  RETURN n;
END $$;

SELECT property.gl_cost_centres_from_org_units();

/* Renumber what is not four digits. A short number is padded; anything else
   is given the next free number from 5010 in steps of ten. */
DO $$
DECLARE r record; cand integer := 5010; newc text;
BEGIN
  FOR r IN SELECT id, code FROM property.gl_cost_centre WHERE code !~ '^[0-9]{4}$' ORDER BY sort_order, code LOOP
    newc := NULL;
    IF r.code ~ '^[0-9]{1,3}$' AND NOT EXISTS (SELECT 1 FROM property.gl_cost_centre WHERE code = lpad(r.code, 4, '0')) THEN
      newc := lpad(r.code, 4, '0');
    ELSE
      LOOP
        IF cand > 9999 THEN cand := 1; END IF;
        newc := lpad(cand::text, 4, '0');
        cand := cand + CASE WHEN cand >= 5010 THEN 10 ELSE 1 END;
        EXIT WHEN newc <> '0000' AND NOT EXISTS (SELECT 1 FROM property.gl_cost_centre WHERE code = newc);
      END LOOP;
    END IF;
    UPDATE property.gl_cost_centre SET legacy_code = COALESCE(legacy_code, r.code), code = newc WHERE id = r.id;
    UPDATE property.employee        SET cost_centre_code = newc WHERE cost_centre_code = r.code;
    UPDATE property.payslip         SET cost_centre_code = newc WHERE cost_centre_code = r.code;
    UPDATE property.pcard_card      SET cost_centre_code = newc WHERE cost_centre_code = r.code;
    UPDATE property.pcard_txn       SET cost_centre_code = newc WHERE cost_centre_code = r.code;
    UPDATE property.timesheet_entry SET cost_centre_code = newc WHERE cost_centre_code = r.code;
    UPDATE property.org_unit        SET cost_centre      = newc WHERE cost_centre      = r.code;
  END LOOP;
END $$;

ALTER TABLE property.gl_cost_centre DROP CONSTRAINT IF EXISTS gl_cost_centre_code_numeric;
ALTER TABLE property.gl_cost_centre ADD CONSTRAINT gl_cost_centre_code_numeric CHECK (code ~ '^[0-9]{4}$' AND code <> '0000');

/* ---- projects and sub projects ------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.gl_project (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                      text NOT NULL UNIQUE CHECK (code ~ '^[0-9]{4}$' AND code <> '0000'),
  name                      text NOT NULL,
  kind                      text NOT NULL DEFAULT 'operating' CHECK (kind IN ('operating','capital','grant','program')),
  cost_centre_id            uuid REFERENCES property.gl_cost_centre(id) ON DELETE SET NULL,
  infrastructure_project_id uuid REFERENCES property.infrastructure_project(id) ON DELETE SET NULL,
  job_id                    uuid REFERENCES property.job(id) ON DELETE SET NULL,
  responsible_user_id       uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  approved_budget           numeric(16,2),
  start_date                date,
  end_date                  date,
  status                    text NOT NULL DEFAULT 'active' CHECK (status IN ('proposed','active','complete','closed')),
  is_active                 boolean NOT NULL DEFAULT true,
  legacy_code               text,
  notes                     text,
  created_by                uuid,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.gl_sub_project (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES property.gl_project(id) ON DELETE CASCADE,
  code            text NOT NULL CHECK (code ~ '^[0-9]{4}$' AND code <> '0000'),
  name            text NOT NULL,
  kind            text NOT NULL DEFAULT 'stage' CHECK (kind IN ('stage','package','asset','activity','funding')),
  approved_budget numeric(16,2),
  is_active       boolean NOT NULL DEFAULT true,
  legacy_code     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, code)
);

/* Project and sub project on every line coded to the ledger, and a cost
   centre on bill and invoice lines, which had only an account. */
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['gl_entry','gl_history_line','gl_commitment','budget_line','budget_adjustment',
                           'purchase_requisition_line','purchase_order_line','ap_invoice_line','ar_invoice_line'] LOOP
    EXECUTE format('ALTER TABLE property.%I ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES property.gl_project(id)', t);
    EXECUTE format('ALTER TABLE property.%I ADD COLUMN IF NOT EXISTS sub_project_id uuid REFERENCES property.gl_sub_project(id)', t);
  END LOOP;
END $$;
ALTER TABLE property.ap_invoice_line   ADD COLUMN IF NOT EXISTS cost_centre_id uuid REFERENCES property.gl_cost_centre(id);
ALTER TABLE property.ar_invoice_line   ADD COLUMN IF NOT EXISTS cost_centre_id uuid REFERENCES property.gl_cost_centre(id);
ALTER TABLE property.budget_adjustment ADD COLUMN IF NOT EXISTS cost_centre_id uuid REFERENCES property.gl_cost_centre(id);
ALTER TABLE property.gl_commitment     ADD COLUMN IF NOT EXISTS cost_centre_id uuid REFERENCES property.gl_cost_centre(id);
CREATE INDEX IF NOT EXISTS gl_entry_project_idx ON property.gl_entry (project_id) WHERE project_id IS NOT NULL;

/* A sub project belongs to one project: naming one fills in its project, and
   naming a different project is refused, on every coded line alike. */
CREATE OR REPLACE FUNCTION property.trg_gl_sub_project_matches() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p uuid;
BEGIN
  IF NEW.sub_project_id IS NOT NULL THEN
    SELECT project_id INTO p FROM property.gl_sub_project WHERE id = NEW.sub_project_id;
    IF NEW.project_id IS NULL THEN NEW.project_id := p;
    ELSIF NEW.project_id <> p THEN
      RAISE EXCEPTION 'That sub project belongs to a different project.' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['gl_entry','gl_history_line','gl_commitment','budget_line','budget_adjustment',
                           'purchase_requisition_line','purchase_order_line','ap_invoice_line','ar_invoice_line'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_gl_sub_project_matches ON property.%I', t);
    EXECUTE format('CREATE TRIGGER trg_gl_sub_project_matches BEFORE INSERT OR UPDATE OF project_id, sub_project_id ON property.%I FOR EACH ROW EXECUTE FUNCTION property.trg_gl_sub_project_matches()', t);
  END LOOP;
END $$;

/* The account number as people read it: 1100-5400-0000-0000. */
CREATE OR REPLACE FUNCTION property.gl_account_string(p_cc uuid, p_account uuid, p_project uuid, p_sub uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT code FROM property.gl_cost_centre WHERE id = p_cc), '0000') || '-' ||
         COALESCE((SELECT code FROM property.gl_account WHERE id = p_account), '0000') || '-' ||
         COALESCE((SELECT code FROM property.gl_project WHERE id = p_project), '0000') || '-' ||
         COALESCE((SELECT code FROM property.gl_sub_project WHERE id = p_sub), '0000')
$$;

/* ---- budgets ------------------------------------------------------------- */
ALTER TABLE property.budget_line ADD COLUMN IF NOT EXISTS months numeric(16,2)[];

CREATE TABLE IF NOT EXISTS property.budget_variation (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference       text NOT NULL UNIQUE,
  version_id      uuid NOT NULL REFERENCES property.budget_version(id) ON DELETE CASCADE,
  line_id         uuid REFERENCES property.budget_line(id) ON DELETE SET NULL,
  account_id      uuid NOT NULL REFERENCES property.gl_account(id),
  cost_centre_id  uuid NOT NULL REFERENCES property.gl_cost_centre(id),
  project_id      uuid REFERENCES property.gl_project(id),
  sub_project_id  uuid REFERENCES property.gl_sub_project(id),
  review_kind     text NOT NULL CHECK (review_kind IN ('monthly','quarterly','annual')),
  review_period   text NOT NULL,
  amount          numeric(16,2) NOT NULL CHECK (amount <> 0),
  reason          text NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','withdrawn')),
  approval_id     uuid REFERENCES property.approval_request(id) ON DELETE SET NULL,
  approver_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL,
  requested_by    uuid,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz,
  decision_note   text
);
CREATE INDEX IF NOT EXISTS budget_variation_version_idx ON property.budget_variation (version_id, status);
DROP TRIGGER IF EXISTS trg_gl_sub_project_matches ON property.budget_variation;
CREATE TRIGGER trg_gl_sub_project_matches BEFORE INSERT OR UPDATE OF project_id, sub_project_id ON property.budget_variation FOR EACH ROW EXECUTE FUNCTION property.trg_gl_sub_project_matches();

INSERT INTO property.approval_kind (code, label, is_system, route_rule, due_days, escalate_after_days)
VALUES ('budget_variation', 'Budget variation', true, 'manager', 5, 10)
ON CONFLICT (code) DO NOTHING;

CREATE SEQUENCE IF NOT EXISTS meta.seq_budget_variation;

/* A variation is held in the approvals engine like any other held change. */
ALTER TABLE property.held_change DROP CONSTRAINT IF EXISTS held_change_kind_chk;
ALTER TABLE property.held_change ADD CONSTRAINT held_change_kind_chk
  CHECK (kind IN ('payroll_change','position_change','supplier_bank','write_off','capitalisation','budget_variation'));

/* The requisition screen offers a nominated approver; purchases now take one,
   and the nominee's delegation is checked against the amount (build 50). */
UPDATE property.approval_kind SET allow_nominate = true WHERE code = 'purchase' AND NOT allow_nominate;

/* ---- data migration: accept or rewind ------------------------------------ */
ALTER TABLE imports.import_batch ADD COLUMN IF NOT EXISTS accepted_at timestamptz;
ALTER TABLE imports.import_batch ADD COLUMN IF NOT EXISTS accepted_by uuid;
