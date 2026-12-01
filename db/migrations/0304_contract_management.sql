-- =============================================================================
-- 0304_contract_management.sql
--
-- CONTRACT MANAGEMENT: everything about a contract that is not the publishing of
-- a register.
--
-- ===================== WHAT WAS ALREADY HERE, AND WHY IT STAYS ===============
--
-- `property.procurement_contract` (migration 0108) is the STATUTORY REGISTER: a
-- council must publish contracts at or above the GIPA threshold under s.27E of
-- the Government Information (Public Access) Act 2009, and that table exists to
-- answer that one obligation. It holds a number, a title, a contractor, a value
-- and two dates, and that is all a register needs.
--
-- This migration does NOT create a second contract table. There is one contract
-- record and two screens over it, because PUBLISHING A REGISTER and MANAGING A
-- CONTRACT are two different jobs: the register is a yearly disclosure to the
-- public, and the management of a contract is a daily question about milestones,
-- variations, retentions, expiry and who is allowed to engage a contractor whose
-- insurance has lapsed. A second table would mean a council could have a
-- contract in the register that the contract owner cannot see, and a contract
-- being managed that the register does not publish, and both have happened in
-- real councils using two spreadsheets for exactly this reason.
--
-- So `procurement_contract` GAINS COLUMNS here, and everything that hangs off a
-- contract gets a table of its own.
--
-- ========================= THE ONE IDEA THIS MODULE HAS ======================
--
-- A CONTRACT'S VALUE IS A CALCULATION, NEVER A FIELD SOMEBODY EDITS.
--
-- `value` is the ORIGINAL awarded value and is never changed after award. The
-- CURRENT value is the original plus the sum of APPROVED variations, and that is
-- a derivation, not a stored number: `current_value` below is a cache in exactly
-- the sense migration 0303 documents, recomputed by trigger from the variation
-- table every time a variation is approved, declined or withdrawn.
--
-- The alternative is the universal one and it is why councils end up with a
-- spreadsheet beside the system: somebody edits the contract value when a
-- variation is approved, and from that moment the original value is gone. The
-- question an auditor actually asks is "what did this contract start at and what
-- is it now, and who approved the difference", and a single editable field cannot
-- answer any of the three parts.
--
-- ========================== AND THE SECOND IDEA ==============================
--
-- A COMPLIANCE DOCUMENT THAT HAS EXPIRED IS A REFUSAL, NOT A COLOURED ROW.
--
-- A contractor's public liability insurance, workers compensation certificate and
-- SafeWork licences are held against the CREDITOR, not against one contract,
-- because they are the same certificate on every contract that contractor holds.
-- `contractor_compliance_doc` carries an issue date and an expiry date and
-- nothing else is needed: whether it is current is a comparison with today, so
-- there is no state column to go stale overnight.
--
-- What makes it a control rather than a report is that the module answers
-- "may this contractor be engaged or paid" as a question with reasons attached,
-- and the purchase order screen asks it. The requirement is explicit that an
-- expired or missing document must RESTRICT further engagement or payment, so
-- the answer has to be computable at the moment somebody raises an order.
-- =============================================================================

-- --- 1. The contract type, its checklist and its template -------------------
/* A council's contracts fall into a handful of kinds and each kind has its own
 * planning checklist: a construction contract needs a works insurance
 * certificate and a defects liability period, a professional services contract
 * needs neither, a lease needs a registered plan. The checklist is DATA because
 * it is a council's own procedure, and the module instantiates a copy onto each
 * contract so that ticking an item is a fact about that contract rather than a
 * change to the procedure. */
CREATE TABLE IF NOT EXISTS property.contract_type (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL,
  name          text NOT NULL,
  description   text,
  -- What a council calls this kind of work, which is what the register groups by.
  category      text,
  -- Does this kind of contract normally go to tender? Advisory on the record.
  expects_tender boolean NOT NULL DEFAULT false,
  -- The default number of days before expiry the owner is told. 0 means never.
  notice_days   int NOT NULL DEFAULT 90,
  -- A defects liability period in months, where the kind of work has one.
  defects_months int,
  -- The retention a council normally withholds, as a percentage. Advisory.
  retention_percent numeric,
  -- The council's own wording for this kind of contract, used by the summary.
  template_text text,
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 100,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_type_code_uq UNIQUE (code)
);

CREATE TABLE IF NOT EXISTS property.contract_type_checklist (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_type_id uuid NOT NULL REFERENCES property.contract_type(id) ON DELETE CASCADE,
  -- planning: before the contract is executed. closure: before it may be closed.
  phase         text NOT NULL DEFAULT 'planning',
  label         text NOT NULL,
  detail        text,
  is_required   boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 100,
  created_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_type_checklist_phase_chk CHECK (phase IN ('planning','closure'))
);
CREATE INDEX IF NOT EXISTS idx_contract_type_checklist_type
  ON property.contract_type_checklist (contract_type_id, phase, sort_order);

-- --- 2. What the contract record gains -------------------------------------
ALTER TABLE property.procurement_contract
  ADD COLUMN IF NOT EXISTS contract_type_id uuid REFERENCES property.contract_type(id) ON DELETE SET NULL,
  -- Where the contract is in its own life, which is NOT the same as `status`:
  -- status says active or expired, this says how far through establishment it is.
  ADD COLUMN IF NOT EXISTS procurement_status text NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS estimated_value numeric,
  -- What the council has to report about this contract, and to whom. Free text
  -- on purpose: a grant deed's reporting obligations are its own words.
  ADD COLUMN IF NOT EXISTS reporting_obligations text,
  -- The officer who owns the contract, as a staff user and as a name. Both,
  -- for the reason stores keeps `taken_by` beside `employee_id`: the person who
  -- owns a contract is often named in the deed before they have a login.
  ADD COLUMN IF NOT EXISTS owner_user_id uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS owner_name text,
  ADD COLUMN IF NOT EXISTS owner_email text,
  -- What the spend is coded to, which is what makes a contract's financial
  -- position comparable with the works programme.
  ADD COLUMN IF NOT EXISTS job_id uuid REFERENCES property.job(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS grant_award_id uuid REFERENCES property.grant_award(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS project_code text,
  /* THE CACHE. original value + approved variations. Maintained by trigger from
     contract_variation, never by a screen. See the header. */
  ADD COLUMN IF NOT EXISTS current_value numeric,
  ADD COLUMN IF NOT EXISTS variation_count int NOT NULL DEFAULT 0,
  -- Days before expiry the owner is told. Copied from the type, overridable.
  ADD COLUMN IF NOT EXISTS notice_days int,
  -- The two completions a construction contract has, and they are different:
  -- practical completion starts the defects liability period, final completion
  -- ends it and is when the last retention is released.
  ADD COLUMN IF NOT EXISTS practical_completion_date date,
  ADD COLUMN IF NOT EXISTS defects_until date,
  ADD COLUMN IF NOT EXISTS final_completion_date date,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by uuid REFERENCES platform.app_user(id),
  ADD COLUMN IF NOT EXISTS closure_note text,
  -- When the records officer was told the contract is closed and the file can be
  -- archived. A timestamp rather than a boolean, because "who was told and when"
  -- is the question asked afterwards.
  ADD COLUMN IF NOT EXISTS records_notified_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_by uuid REFERENCES platform.app_user(id);

ALTER TABLE property.procurement_contract
  DROP CONSTRAINT IF EXISTS contract_procurement_status_chk;
ALTER TABLE property.procurement_contract
  ADD CONSTRAINT contract_procurement_status_chk
  CHECK (procurement_status IN ('draft','planning','out_to_market','evaluating','awarded','executed','in_delivery','practical_completion','closed','abandoned'));

CREATE INDEX IF NOT EXISTS idx_proc_contract_type ON property.procurement_contract (contract_type_id);
CREATE INDEX IF NOT EXISTS idx_proc_contract_owner ON property.procurement_contract (owner_user_id);
CREATE INDEX IF NOT EXISTS idx_proc_contract_end ON property.procurement_contract (end_date)
  WHERE status = 'active';

-- A purchase order and a supplier bill can each be against a contract.
ALTER TABLE property.purchase_order
  ADD COLUMN IF NOT EXISTS contract_id uuid REFERENCES property.procurement_contract(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_po_contract ON property.purchase_order (contract_id)
  WHERE contract_id IS NOT NULL;
ALTER TABLE property.ap_invoice
  ADD COLUMN IF NOT EXISTS contract_id uuid REFERENCES property.procurement_contract(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_ap_invoice_contract ON property.ap_invoice (contract_id)
  WHERE contract_id IS NOT NULL;

-- --- 3. The contract's own checklist ---------------------------------------
CREATE TABLE IF NOT EXISTS property.contract_checklist_item (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id   uuid NOT NULL REFERENCES property.procurement_contract(id) ON DELETE CASCADE,
  phase         text NOT NULL DEFAULT 'planning',
  label         text NOT NULL,
  detail        text,
  is_required   boolean NOT NULL DEFAULT true,
  is_done       boolean NOT NULL DEFAULT false,
  done_by       uuid REFERENCES platform.app_user(id),
  done_at       timestamptz,
  note          text,
  sort_order    int NOT NULL DEFAULT 100,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_checklist_phase_chk CHECK (phase IN ('planning','closure'))
);
CREATE INDEX IF NOT EXISTS idx_contract_checklist_contract
  ON property.contract_checklist_item (contract_id, phase, sort_order);

-- --- 4. Milestones, review dates and deliverables --------------------------
/* One table for three things the requirement names separately, because they are
 * the same shape: a date, a thing that has to happen by it, and whether it did.
 * `kind` keeps them apart on screen. A milestone can carry a VALUE, which is
 * what makes a payment milestone a payment milestone, and can be linked to a
 * grant award so that a council's own claim to a funding body can be scheduled
 * off the contractor's progress. */
CREATE TABLE IF NOT EXISTS property.contract_milestone (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id   uuid NOT NULL REFERENCES property.procurement_contract(id) ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'milestone',
  name          text NOT NULL,
  detail        text,
  due_date      date,
  -- The payment or claim this milestone is worth, where it is worth anything.
  value         numeric,
  -- Where the money comes from, for a grant-funded milestone: the council claims
  -- this amount from the funding body when the milestone is met.
  grant_award_id uuid REFERENCES property.grant_award(id) ON DELETE SET NULL,
  claim_due_date date,
  claimed_at    timestamptz,
  claimed_amount numeric,
  state         text NOT NULL DEFAULT 'pending',
  completed_date date,
  completed_by  uuid REFERENCES platform.app_user(id),
  -- Days before the due date the owner is told. NULL uses the contract's own.
  notice_days   int,
  note          text,
  sort_order    int NOT NULL DEFAULT 100,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_milestone_kind_chk CHECK (kind IN ('milestone','review','deliverable','payment','notification')),
  CONSTRAINT contract_milestone_state_chk CHECK (state IN ('pending','met','missed','waived','cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_contract_milestone_contract
  ON property.contract_milestone (contract_id, due_date);
CREATE INDEX IF NOT EXISTS idx_contract_milestone_due
  ON property.contract_milestone (due_date) WHERE state = 'pending';

-- --- 5. Variations ---------------------------------------------------------
/* The table the module exists for. A variation changes scope, cost, time or a
 * milestone, is approved by somebody with the delegation to approve it, and ONLY
 * THEN changes the contract's current value.
 *
 * `approval_id` links to the ordinary approval request, which is the one
 * approval mechanism this product has: the same inbox a leave request, a
 * timesheet and a purchase go through, routed up the reporting line to the first
 * position whose delegation covers the amount. A second approval mechanism for
 * variations would be a second place for an approval to go missing. */
CREATE TABLE IF NOT EXISTS property.contract_variation (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id   uuid NOT NULL REFERENCES property.procurement_contract(id) ON DELETE CASCADE,
  variation_number text NOT NULL,
  kind          text NOT NULL DEFAULT 'scope',
  title         text NOT NULL,
  description   text,
  reason        text,
  -- Signed. A variation can reduce a contract, and an omission is a variation.
  value_change  numeric NOT NULL DEFAULT 0,
  time_change_days int NOT NULL DEFAULT 0,
  -- The new end date this variation would produce, where it moves the date.
  revised_end_date date,
  state         text NOT NULL DEFAULT 'draft',
  requested_by  uuid REFERENCES platform.app_user(id),
  requested_at  timestamptz,
  -- The approval this was routed through, and what came back.
  approval_id   uuid REFERENCES property.approval_request(id) ON DELETE SET NULL,
  decided_at    timestamptz,
  decided_by    uuid REFERENCES platform.app_user(id),
  decision_note text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_variation_number_uq UNIQUE (variation_number),
  CONSTRAINT contract_variation_kind_chk CHECK (kind IN ('scope','cost','time','milestone','omission','other')),
  CONSTRAINT contract_variation_state_chk CHECK (state IN ('draft','submitted','approved','declined','withdrawn'))
);
CREATE INDEX IF NOT EXISTS idx_contract_variation_contract
  ON property.contract_variation (contract_id, created_at);
CREATE INDEX IF NOT EXISTS idx_contract_variation_approval
  ON property.contract_variation (approval_id) WHERE approval_id IS NOT NULL;

/* THE CURRENT VALUE, MAINTAINED HERE AND NOWHERE ELSE.
 *
 * A trigger rather than service code, deliberately: the variation table is
 * written from the module, from the approvals inbox when a Director decides, and
 * from a data load at cutover, and a cache maintained in one of three callers is
 * a cache that is wrong after the other two. Recomputed from the table rather
 * than adjusted by the delta, so a correction to a variation cannot leave the
 * total carrying the old figure. */
CREATE OR REPLACE FUNCTION property.contract_recalc_value() RETURNS trigger AS $$
DECLARE
  cid uuid := COALESCE(NEW.contract_id, OLD.contract_id);
BEGIN
  UPDATE property.procurement_contract c
     SET current_value = COALESCE(c.value, 0) + COALESCE((
           SELECT sum(v.value_change) FROM property.contract_variation v
            WHERE v.contract_id = cid AND v.state = 'approved'), 0),
         variation_count = COALESCE((
           SELECT count(*) FROM property.contract_variation v
            WHERE v.contract_id = cid AND v.state = 'approved'), 0)
   WHERE c.id = cid;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_contract_variation_value ON property.contract_variation;
CREATE TRIGGER trg_contract_variation_value
  AFTER INSERT OR UPDATE OR DELETE ON property.contract_variation
  FOR EACH ROW EXECUTE FUNCTION property.contract_recalc_value();

/* And the current value of a contract with no variations is its own value, which
 * has to be true from the moment the contract is created rather than from the
 * first variation. One statement on insert and on a change of `value`. */
CREATE OR REPLACE FUNCTION property.contract_seed_current_value() RETURNS trigger AS $$
BEGIN
  IF NEW.current_value IS NULL OR (TG_OP = 'UPDATE' AND NEW.value IS DISTINCT FROM OLD.value) THEN
    NEW.current_value := COALESCE(NEW.value, 0) + COALESCE((
      SELECT sum(v.value_change) FROM property.contract_variation v
       WHERE v.contract_id = NEW.id AND v.state = 'approved'), 0);
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_contract_seed_value ON property.procurement_contract;
CREATE TRIGGER trg_contract_seed_value
  BEFORE INSERT OR UPDATE ON property.procurement_contract
  FOR EACH ROW EXECUTE FUNCTION property.contract_seed_current_value();

UPDATE property.procurement_contract SET current_value = COALESCE(value, 0)
 WHERE current_value IS NULL;

-- The approvals inbox has to be allowed to carry a variation.
ALTER TABLE property.approval_request DROP CONSTRAINT IF EXISTS approval_kind_chk;
ALTER TABLE property.approval_request
  ADD CONSTRAINT approval_kind_chk
  CHECK (kind IN ('leave','timesheet','purchase','recruitment','higher_duties','variation','other'));

-- --- 6. Retentions, bank guarantees and security deposits ------------------
/* Money or an instrument the council is HOLDING, and the date it has to be given
 * back. This is the thing most often lost: a bank guarantee sits in a safe for
 * six years after the contract finished because the release date was in a
 * spreadsheet nobody maintained, and the contractor's facility is tied up the
 * whole time.
 *
 * It is not a general ledger posting. A retention withheld from a progress
 * payment IS a ledger entry and belongs to accounts payable, which already does
 * it; this table is the REGISTER of what is held and when it falls due, with the
 * ledger journal referenced where there is one. */
CREATE TABLE IF NOT EXISTS property.contract_security (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id   uuid NOT NULL REFERENCES property.procurement_contract(id) ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'retention',
  reference     text,
  institution   text,
  amount        numeric NOT NULL DEFAULT 0,
  held_from     date,
  -- When it must be released. The whole point of the table.
  release_due   date,
  -- A guarantee can expire on its own terms, which is a different date again and
  -- the one a council must act BEFORE.
  expiry_date   date,
  released_at   timestamptz,
  released_by   uuid REFERENCES platform.app_user(id),
  released_amount numeric,
  release_note  text,
  gl_journal_id uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL,
  note          text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_security_kind_chk
    CHECK (kind IN ('retention','bank_guarantee','security_deposit','insurance_bond','cash_bond')),
  CONSTRAINT contract_security_amount_chk CHECK (amount >= 0)
);
CREATE INDEX IF NOT EXISTS idx_contract_security_contract ON property.contract_security (contract_id);
CREATE INDEX IF NOT EXISTS idx_contract_security_due
  ON property.contract_security (release_due) WHERE released_at IS NULL;

-- --- 7. The communication log ----------------------------------------------
/* Phone calls, emails, site discussions and non-compliance notices. One row per
 * thing said, with `is_non_compliance` called out as its own column rather than
 * left as a category, because "has this contractor ever been put on notice" is a
 * question asked at the next tender and reading it out of free text is not an
 * answer. */
CREATE TABLE IF NOT EXISTS property.contract_communication (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id   uuid NOT NULL REFERENCES property.procurement_contract(id) ON DELETE CASCADE,
  happened_at   timestamptz NOT NULL DEFAULT now(),
  kind          text NOT NULL DEFAULT 'note',
  direction     text NOT NULL DEFAULT 'out',
  with_whom     text,
  subject       text NOT NULL,
  detail        text,
  is_non_compliance boolean NOT NULL DEFAULT false,
  -- What the council asked for and by when, on a non-compliance notice.
  response_due  date,
  resolved_at   timestamptz,
  resolved_note text,
  officer       text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_comm_kind_chk
    CHECK (kind IN ('call','email','meeting','site','letter','notice','note')),
  CONSTRAINT contract_comm_direction_chk CHECK (direction IN ('in','out','internal'))
);
CREATE INDEX IF NOT EXISTS idx_contract_comm_contract
  ON property.contract_communication (contract_id, happened_at DESC);
CREATE INDEX IF NOT EXISTS idx_contract_comm_noncompliance
  ON property.contract_communication (contract_id) WHERE is_non_compliance;

-- --- 8. Contractor compliance ----------------------------------------------
/* WHAT EVERY CONTRACTOR MUST HOLD, as a council's own list. The requirement
 * table is what makes "missing" computable: without it the product could only
 * report on documents that exist, and a contractor with NO public liability
 * certificate at all would look compliant. */
CREATE TABLE IF NOT EXISTS property.compliance_requirement (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL,
  name          text NOT NULL,
  description   text,
  -- Which kinds of contract it applies to. Empty means every one of them.
  applies_to_category text,
  is_mandatory  boolean NOT NULL DEFAULT true,
  -- Days before expiry the contractor and the contract owner are told.
  notice_days   int NOT NULL DEFAULT 30,
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 100,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT compliance_requirement_code_uq UNIQUE (code)
);

/* THE DOCUMENT ITSELF, HELD AGAINST THE CONTRACTOR AND NOT THE CONTRACT.
 *
 * A contractor's public liability certificate is one certificate covering every
 * contract they hold with the council, so holding it per contract would mean the
 * same renewal entered eleven times and ten of them going stale. `contract_id`
 * is here and nullable for the genuine exception: a works insurance policy taken
 * out for one project only.
 *
 * THERE IS NO STATE COLUMN. Whether a certificate is current is a comparison
 * between its expiry date and today, and a stored state is a state that is wrong
 * every morning until something updates it. */
CREATE TABLE IF NOT EXISTS property.contractor_compliance_doc (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creditor_id   uuid NOT NULL REFERENCES property.ap_creditor(id) ON DELETE CASCADE,
  requirement_id uuid REFERENCES property.compliance_requirement(id) ON DELETE SET NULL,
  contract_id   uuid REFERENCES property.procurement_contract(id) ON DELETE SET NULL,
  -- Named here as well as linked, so a document for something the council has
  -- since stopped requiring still says what it is.
  name          text NOT NULL,
  reference     text,
  issuer        text,
  issued_date   date,
  expiry_date   date,
  -- The sum insured, where the document is an insurance certificate.
  cover_amount  numeric,
  note          text,
  -- Superseded by a later certificate for the same requirement. Kept, not
  -- deleted: the question "were they covered in March" needs the old one.
  superseded_by uuid REFERENCES property.contractor_compliance_doc(id) ON DELETE SET NULL,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_compliance_doc_creditor
  ON property.contractor_compliance_doc (creditor_id, expiry_date);
CREATE INDEX IF NOT EXISTS idx_compliance_doc_expiry
  ON property.contractor_compliance_doc (expiry_date) WHERE superseded_by IS NULL;

-- --- 9. Contractor performance ---------------------------------------------
/* Scored per contract per period, because "how is this contractor" is a question
 * about a particular job as well as about the company. The COMMENT is the
 * sensitive part the non-functional requirement is about: a frank note about a
 * contractor's site supervisor is a document a council would rather not disclose
 * by accident, so it is readable only on `contracts.performance` and the service
 * strips it for everybody else rather than relying on a screen not to draw it. */
CREATE TABLE IF NOT EXISTS property.contractor_performance (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creditor_id   uuid NOT NULL REFERENCES property.ap_creditor(id) ON DELETE CASCADE,
  contract_id   uuid REFERENCES property.procurement_contract(id) ON DELETE SET NULL,
  period_end    date NOT NULL DEFAULT current_date,
  -- Five criteria, each 1 to 5. The requirement names quality, timeliness and
  -- safety; cost control and communication are the two every council adds.
  quality       int,
  timeliness    int,
  safety        int,
  cost_control  int,
  communication int,
  -- Stored rather than derived, because the weighting a council uses is its own
  -- and a stored average is what a trend is drawn from.
  overall       numeric,
  would_engage_again boolean,
  comment       text,
  scored_by     uuid REFERENCES platform.app_user(id),
  scored_at     timestamptz NOT NULL DEFAULT now(),
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contractor_perf_range_chk CHECK (
    (quality IS NULL OR quality BETWEEN 1 AND 5)
    AND (timeliness IS NULL OR timeliness BETWEEN 1 AND 5)
    AND (safety IS NULL OR safety BETWEEN 1 AND 5)
    AND (cost_control IS NULL OR cost_control BETWEEN 1 AND 5)
    AND (communication IS NULL OR communication BETWEEN 1 AND 5))
);
CREATE INDEX IF NOT EXISTS idx_contractor_perf_creditor
  ON property.contractor_performance (creditor_id, period_end DESC);
CREATE INDEX IF NOT EXISTS idx_contractor_perf_contract
  ON property.contractor_performance (contract_id);

-- --- 10. Lessons learned ---------------------------------------------------
/* A repository rather than a field on the contract, because the point of a
 * lesson is that it is read by the next person writing a contract of the same
 * KIND, which means it has to be searchable away from the contract it came
 * from. */
CREATE TABLE IF NOT EXISTS property.contract_lesson (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id   uuid REFERENCES property.procurement_contract(id) ON DELETE SET NULL,
  contract_type_id uuid REFERENCES property.contract_type(id) ON DELETE SET NULL,
  category      text NOT NULL DEFAULT 'delivery',
  title         text NOT NULL,
  what_happened text,
  what_to_change text,
  -- Does this lesson change the TEMPLATE for this kind of contract? The
  -- requirement asks that lessons inform future templates, and a flag somebody
  -- has to act on is the honest version of that: the product cannot rewrite a
  -- council's contract wording by itself.
  changes_template boolean NOT NULL DEFAULT false,
  template_changed_at timestamptz,
  recorded_by   uuid REFERENCES platform.app_user(id),
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_lesson_category_chk
    CHECK (category IN ('procurement','scope','delivery','cost','time','safety','contractor','records','other'))
);
CREATE INDEX IF NOT EXISTS idx_contract_lesson_type
  ON property.contract_lesson (contract_type_id, created_at DESC);

-- --- 11. The module's own settings ----------------------------------------
CREATE TABLE IF NOT EXISTS property.contract_settings (
  id            int PRIMARY KEY DEFAULT 1,
  -- Days before a contract's end date the owner is told, where neither the
  -- contract nor its type says otherwise.
  default_notice_days int NOT NULL DEFAULT 90,
  -- Days before a security's release date or a compliance document's expiry.
  security_notice_days int NOT NULL DEFAULT 30,
  compliance_notice_days int NOT NULL DEFAULT 30,
  -- How far over the current contract value a purchase order may go before the
  -- purchasing officer is warned. A percentage, because a dollar tolerance on a
  -- $40,000 contract and on a $4,000,000 one are not the same question.
  po_tolerance_percent numeric NOT NULL DEFAULT 0,
  -- Where a records officer is told a closed contract's file can be archived.
  records_notify_email text,
  -- Whether an expired mandatory compliance document REFUSES a purchase order
  -- against that contractor, or only warns. Councils differ, and a product that
  -- chose for them would either be ignored or would stop a works crew.
  compliance_blocks_orders boolean NOT NULL DEFAULT false,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_settings_one_row CHECK (id = 1)
);
INSERT INTO property.contract_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- --- 12. Sequences ---------------------------------------------------------
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('CONTRACT_VARIATION_NUMBER', 'Contract variation number', 'CV', 1, 5)
ON CONFLICT (code) DO NOTHING;

-- --- 13. Timestamps --------------------------------------------------------
/* Every table in this migration carries `updated_at`, so every one of them is
 * in the loop. The rule learnt in migration 0300 is the other way round:
 * `platform.set_row_timestamps` RAISES on a table with no `updated_at`, so a
 * table left out of a loop is safe and a table wrongly in one breaks every
 * insert. */
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contract_type','contract_type_checklist','contract_checklist_item',
                           'contract_milestone','contract_variation','contract_security',
                           'contract_communication','compliance_requirement',
                           'contractor_compliance_doc','contractor_performance',
                           'contract_lesson','contract_settings']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_' || t || '_ts') THEN
      EXECUTE format(
        'CREATE TRIGGER trg_%s_ts BEFORE INSERT OR UPDATE ON property.%I '
        || 'FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t, t);
    END IF;
  END LOOP;
END $$;

-- --- 14. The audit trail ---------------------------------------------------
/* Written out one statement each rather than in a loop, because
 * `db/attributiontest.js` reads the migrations with a regular expression and a
 * trigger created inside a format() string is invisible to it. The
 * non-functional requirement here is explicit about a FIXED audit trail of every
 * contract update, approval and status change, which is what these are. */
DROP TRIGGER IF EXISTS trg_audit_contract_type ON property.contract_type;
CREATE TRIGGER trg_audit_contract_type AFTER INSERT OR UPDATE OR DELETE ON property.contract_type
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_type_checklist ON property.contract_type_checklist;
CREATE TRIGGER trg_audit_contract_type_checklist AFTER INSERT OR UPDATE OR DELETE ON property.contract_type_checklist
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_checklist_item ON property.contract_checklist_item;
CREATE TRIGGER trg_audit_contract_checklist_item AFTER INSERT OR UPDATE OR DELETE ON property.contract_checklist_item
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_milestone ON property.contract_milestone;
CREATE TRIGGER trg_audit_contract_milestone AFTER INSERT OR UPDATE OR DELETE ON property.contract_milestone
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_variation ON property.contract_variation;
CREATE TRIGGER trg_audit_contract_variation AFTER INSERT OR UPDATE OR DELETE ON property.contract_variation
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_security ON property.contract_security;
CREATE TRIGGER trg_audit_contract_security AFTER INSERT OR UPDATE OR DELETE ON property.contract_security
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_communication ON property.contract_communication;
CREATE TRIGGER trg_audit_contract_communication AFTER INSERT OR UPDATE OR DELETE ON property.contract_communication
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_compliance_requirement ON property.compliance_requirement;
CREATE TRIGGER trg_audit_compliance_requirement AFTER INSERT OR UPDATE OR DELETE ON property.compliance_requirement
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contractor_compliance_doc ON property.contractor_compliance_doc;
CREATE TRIGGER trg_audit_contractor_compliance_doc AFTER INSERT OR UPDATE OR DELETE ON property.contractor_compliance_doc
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contractor_performance ON property.contractor_performance;
CREATE TRIGGER trg_audit_contractor_performance AFTER INSERT OR UPDATE OR DELETE ON property.contractor_performance
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_lesson ON property.contract_lesson;
CREATE TRIGGER trg_audit_contract_lesson AFTER INSERT OR UPDATE OR DELETE ON property.contract_lesson
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_settings ON property.contract_settings;
CREATE TRIGGER trg_audit_contract_settings AFTER INSERT OR UPDATE OR DELETE ON property.contract_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
