-- =============================================================================
-- 0204 — Council Meeting Management: the REPORT.
--
-- A council report is the unit of work this whole module exists to move. It is
-- written by an officer, contributed to by two or three others, reviewed by a
-- manager, authorised by a director or the General Manager, and then it becomes
-- an item on an agenda and — days later — a resolution the council has to
-- deliver. Today, at most councils, all of that happens to a Word file in an
-- email thread.
--
-- Four properties of this schema are the reason it is not a Word file:
--
--  1. SECTION-LEVEL EVERYTHING. A report is not a blob of text; it is a row per
--     section (gov_report_section). Contribution, locking, comments and access
--     are all per section, because that is the grain at which the work actually
--     happens: the finance officer writes "Financial implications" and has no
--     business in "Legal and policy implications".
--
--  2. NO SILENT OVERWRITE. Two officers editing the same section is the single
--     most common way work is lost in the Word workflow. This schema refuses it
--     twice over — an advisory LOCK with an expiry (so a person who closes their
--     laptop does not block the report forever) and a row VERSION that makes a
--     save against stale content fail rather than win. See the columns.
--
--  3. A VERSION IS A SNAPSHOT, NOT A DIFF. gov_report_version holds the whole
--     report as jsonb at that moment. Diffs are computed between any two
--     versions on demand (apps/api/src/governance/diff.ts) rather than stored,
--     because a stored diff chain can only answer "what changed at step n",
--     while §6.2 asks for a diff between ANY two versions.
--
--  4. AUTHORISATION IS READ FROM THE POSITION. §5 is explicit: "Delegation and
--     authorisation limits (who can sign off a report, at what level) are read
--     from the staff member's position in the platform rather than maintained a
--     second time inside the meetings module." So an approval step does not name
--     a person. It names a REQUIREMENT — a position, or a minimum
--     property.position.purchase_limit, or "must be a manager" — and the module
--     asks the org chart (migration 0158) whether the officer signing satisfies
--     it, including through the acting delegations in 0158 and 0175.
--
-- ---- THE STATUTORY DEADLINE, WHICH IS THE HEADLINE ---------------------------
-- §3.7 and §6.3: "the system will not let a late report bypass the notice period
-- without an explicit, logged exception". That is enforced structurally here and
-- not by a warning on a screen:
--
--   * gov_meeting.business_paper_cutoff_at (migration 0203) is a real timestamp
--     computed in business days from the ruleset.
--   * A report reaches 'ready_for_agenda' only via a service call that compares
--     now() to that timestamp.
--   * Past it, the ONLY way through is a row in gov_late_exception, which cannot
--     exist without an approver, and whose approver must hold a position with
--     approves_late_items — a column added to property.position below, beside
--     approves_leave and approves_timesheets, because it is the same kind of
--     fact about the same seat on the org chart.
--   * gov_report.late_exception_id points at it, so the exception travels with
--     the report onto the agenda and into the audit log, rather than being a
--     tick somebody remembers.
--
-- Additive and idempotent throughout.
-- =============================================================================

-- ---- 0. The delegation that signs off a late item ---------------------------
-- Beside approves_leave and approves_timesheets, in the table that already holds
-- every other delegation. A council whose GM delegates this to the Directors
-- sets it on those positions; nothing in this module keeps a second list.
ALTER TABLE property.position
  ADD COLUMN IF NOT EXISTS approves_late_items boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS authorises_reports  boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN property.position.approves_late_items IS
  'This seat may sign a late-item exception admitting a report to an agenda after the business-paper cut-off (governance module, §6.3). The General Manager''s position by default.';

-- ---- 1. Report templates ----------------------------------------------------
CREATE TABLE IF NOT EXISTS property.report_template (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE,
  name            text NOT NULL,
  description     text,
  meeting_type_id uuid REFERENCES property.meeting_type(id) ON DELETE SET NULL,
  is_default      boolean NOT NULL DEFAULT false,
  is_active       boolean NOT NULL DEFAULT true,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

/**
 * A section of a template. `is_mandatory` is the per-council switch §6.1 asks
 * for: a report cannot be submitted for review with a mandatory section empty.
 *
 * `is_recommendation` marks the one section that becomes the motion on the
 * agenda and the starting text of the resolution — so the recommendation is not
 * found by matching a heading string later.
 */
CREATE TABLE IF NOT EXISTS property.report_template_section (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id       uuid NOT NULL REFERENCES property.report_template(id) ON DELETE CASCADE,
  code              text NOT NULL,
  heading           text NOT NULL,
  guidance          text,
  sort_order        int  NOT NULL DEFAULT 0,
  is_mandatory      boolean NOT NULL DEFAULT false,
  is_recommendation boolean NOT NULL DEFAULT false,
  -- A section that only ever appears in the confidential version (e.g. the
  -- commercial detail behind a public recommendation).
  is_confidential_only boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT report_template_section_uq UNIQUE (template_id, code)
);

-- gov_settings' defaults, now that the tables they name exist.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gov_settings_template_fk') THEN
    ALTER TABLE property.gov_settings ADD CONSTRAINT gov_settings_template_fk
      FOREIGN KEY (default_template_id) REFERENCES property.report_template(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ---- 2. The approval chain --------------------------------------------------
CREATE TABLE IF NOT EXISTS property.gov_approval_chain (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE,
  name            text NOT NULL,
  description     text,
  meeting_type_id uuid REFERENCES property.meeting_type(id) ON DELETE SET NULL,
  is_default      boolean NOT NULL DEFAULT false,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

/**
 * One stage of a chain. It names a REQUIREMENT, never a person — see the note at
 * the top of this file. The three requirement columns are ORed with each other
 * only in the sense that a step normally sets one; the service checks every one
 * that is set, so a step may say both "a Director" and "with a limit of at least
 * $200,000" if a council wants belt and braces.
 *
 *   approver_position_id   this exact seat (its incumbent, or whoever is acting)
 *   min_purchase_limit     property.position.purchase_limit >= this. THE
 *                          authorisation limit, read from the org chart. A
 *                          report carrying a $180,000 financial impact routes to
 *                          somebody whose delegation actually covers it.
 *   requires_manager       property.position.is_manager
 *   requires_report_authoriser  property.position.authorises_reports
 */
CREATE TABLE IF NOT EXISTS property.gov_approval_chain_step (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_id              uuid NOT NULL REFERENCES property.gov_approval_chain(id) ON DELETE CASCADE,
  step_no               int  NOT NULL,
  name                  text NOT NULL,
  stage                 text NOT NULL DEFAULT 'review',
  approver_position_id  uuid REFERENCES property.position(id) ON DELETE SET NULL,
  min_purchase_limit    numeric,
  requires_manager      boolean NOT NULL DEFAULT false,
  requires_report_authoriser boolean NOT NULL DEFAULT false,
  -- May this step be skipped when the report has no financial impact?
  skip_when_no_financial_impact boolean NOT NULL DEFAULT false,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_chain_step_uq    UNIQUE (chain_id, step_no),
  CONSTRAINT gov_chain_stage_chk  CHECK (stage IN ('review','authorise'))
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gov_settings_chain_fk') THEN
    ALTER TABLE property.gov_settings ADD CONSTRAINT gov_settings_chain_fk
      FOREIGN KEY (default_chain_id) REFERENCES property.gov_approval_chain(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ---- 3. The report ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.gov_report (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference               text UNIQUE,
  title                   text NOT NULL,
  template_id             uuid REFERENCES property.report_template(id) ON DELETE SET NULL,
  chain_id                uuid REFERENCES property.gov_approval_chain(id) ON DELETE SET NULL,
  meeting_id              uuid REFERENCES property.gov_meeting(id) ON DELETE SET NULL,
  -- Who. Real staff profiles (migration 0158), never typed names — §5.
  author_employee_id      uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  responsible_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL,
  directorate_org_unit_id uuid REFERENCES property.org_unit(id) ON DELETE SET NULL,
  -- Workflow. §3.4's "visible workflow state" is this column plus the approval
  -- rows below; nobody has to chase anybody to find out where a report is.
  status                  text NOT NULL DEFAULT 'draft',
  -- The number the authorisation limit is checked against.
  financial_impact        numeric,
  -- Confidentiality (§6.4).
  is_confidential         boolean NOT NULL DEFAULT false,
  closure_ground_id       uuid REFERENCES property.governance_closure_ground(id) ON DELETE SET NULL,
  confidential_reason     text,
  -- Timeline.
  submitted_at            timestamptz,
  authorised_at           timestamptz,
  authorised_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  ready_for_agenda_at     timestamptz,
  late_exception_id       uuid,
  withdrawn_at            timestamptz,
  withdrawn_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  withdrawal_reason       text,
  resubmission_count      int NOT NULL DEFAULT 0,
  current_version         int NOT NULL DEFAULT 0,
  created_by              uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_report_status_chk CHECK (status IN
    ('draft','in_review','awaiting_authorisation','changes_requested','authorised',
     'ready_for_agenda','on_agenda','withdrawn','resolved','deferred','lapsed')),
  -- A confidential report must say on what ground. Enforced at the table because
  -- a confidential item with no ground cannot lawfully be closed, and the split
  -- publisher would have nothing to print in the closure resolution.
  CONSTRAINT gov_report_ground_chk CHECK (NOT is_confidential OR closure_ground_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_gov_report_meeting ON property.gov_report(meeting_id);
CREATE INDEX IF NOT EXISTS idx_gov_report_status  ON property.gov_report(status);
CREATE INDEX IF NOT EXISTS idx_gov_report_author  ON property.gov_report(author_employee_id);

-- ---- 4. Sections ------------------------------------------------------------
/**
 * `row_version` and the lock columns are the whole of §6.2's "two people cannot
 * silently overwrite the same paragraph", and they do different jobs:
 *
 *   LOCK      is cooperative and social. A person claims a section, everybody
 *             else sees who has it, and it expires so a forgotten claim heals
 *             itself. It stops the collision happening.
 *   row_version IS the guarantee. Every save states the version it was editing;
 *             a save against a version that is no longer current is REFUSED with
 *             the current content, whatever the lock said. It stops the
 *             collision mattering when the lock was bypassed, expired mid-edit,
 *             or the client was a script.
 *
 * A design with only the lock is the Word workflow with extra steps.
 */
CREATE TABLE IF NOT EXISTS property.gov_report_section (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id           uuid NOT NULL REFERENCES property.gov_report(id) ON DELETE CASCADE,
  template_section_id uuid REFERENCES property.report_template_section(id) ON DELETE SET NULL,
  code                text NOT NULL,
  heading             text NOT NULL,
  guidance            text,
  sort_order          int  NOT NULL DEFAULT 0,
  is_mandatory        boolean NOT NULL DEFAULT false,
  is_recommendation   boolean NOT NULL DEFAULT false,
  is_confidential_only boolean NOT NULL DEFAULT false,
  body                text NOT NULL DEFAULT '',
  row_version         int  NOT NULL DEFAULT 0,
  locked_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  locked_at           timestamptz,
  lock_expires_at     timestamptz,
  updated_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  updated_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_report_section_uq UNIQUE (report_id, code)
);
CREATE INDEX IF NOT EXISTS idx_gov_report_section_report ON property.gov_report_section(report_id, sort_order);

-- ---- 5. Contributors --------------------------------------------------------
/**
 * §6.2: "Contributors see only what they are assigned unless given broader
 * access." A row with section_id NULL is that broader access; a row naming a
 * section is access to that section alone. The author, the assigned reviewers
 * and authorisers, and governance staff are not listed here — they are known
 * from the report and the approval rows, and inventing contributor rows for them
 * would be a second, drift-prone copy of the same fact.
 */
CREATE TABLE IF NOT EXISTS property.gov_report_contributor (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id    uuid NOT NULL REFERENCES property.gov_report(id) ON DELETE CASCADE,
  employee_id  uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  section_id   uuid REFERENCES property.gov_report_section(id) ON DELETE CASCADE,
  access       text NOT NULL DEFAULT 'write',
  invited_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  invited_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_contributor_access_chk CHECK (access IN ('read','write'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_gov_contributor_section
    ON property.gov_report_contributor (report_id, employee_id, section_id) WHERE section_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_gov_contributor_whole
    ON property.gov_report_contributor (report_id, employee_id) WHERE section_id IS NULL;

-- ---- 6. Version history -----------------------------------------------------
CREATE TABLE IF NOT EXISTS property.gov_report_version (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id     uuid NOT NULL REFERENCES property.gov_report(id) ON DELETE CASCADE,
  version_no    int  NOT NULL,
  reason        text NOT NULL,
  snapshot      jsonb NOT NULL,
  created_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_report_version_uq UNIQUE (report_id, version_no)
);

-- ---- 7. Comments ------------------------------------------------------------
/**
 * section_id is NOT NULL, deliberately. §6.2 asks for comments "threaded against
 * a specific paragraph, not left as a general email, so nothing is lost when a
 * report moves between five reviewers over two weeks". A nullable section_id
 * would let the product grow a "general comments" box, and every comment anybody
 * could not be bothered to place would end up in it.
 */
CREATE TABLE IF NOT EXISTS property.gov_report_comment (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id     uuid NOT NULL REFERENCES property.gov_report(id) ON DELETE CASCADE,
  section_id    uuid NOT NULL REFERENCES property.gov_report_section(id) ON DELETE CASCADE,
  parent_id     uuid REFERENCES property.gov_report_comment(id) ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'comment',
  body          text NOT NULL,
  status        text NOT NULL DEFAULT 'open',
  author_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  resolved_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  resolved_at   timestamptz,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_comment_kind_chk   CHECK (kind IN ('comment','change_request')),
  CONSTRAINT gov_comment_status_chk CHECK (status IN ('open','resolved'))
);
CREATE INDEX IF NOT EXISTS idx_gov_comment_section ON property.gov_report_comment(section_id, created_at);

-- ---- 8. The approval rows ---------------------------------------------------
CREATE TABLE IF NOT EXISTS property.gov_report_approval (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id           uuid NOT NULL REFERENCES property.gov_report(id) ON DELETE CASCADE,
  chain_id            uuid REFERENCES property.gov_approval_chain(id) ON DELETE SET NULL,
  step_no             int  NOT NULL,
  name                text NOT NULL,
  stage               text NOT NULL,
  -- The requirement, copied from the chain step at submission so that editing
  -- the chain later cannot rewrite the history of an approval already given.
  approver_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL,
  min_purchase_limit  numeric,
  requires_manager    boolean NOT NULL DEFAULT false,
  requires_report_authoriser boolean NOT NULL DEFAULT false,
  status              text NOT NULL DEFAULT 'pending',
  decided_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  decided_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL,
  -- 'self' | 'acting_delegate' | 'position_delegate' — how the signer qualified.
  decided_via         text,
  decided_at          timestamptz,
  note                text,
  -- Which submission round this row belongs to, so a withdrawn-and-resubmitted
  -- report keeps every earlier round rather than overwriting it.
  round               int NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_approval_status_chk CHECK (status IN ('pending','approved','changes_requested','escalated','skipped','superseded')),
  CONSTRAINT gov_approval_stage_chk  CHECK (stage IN ('review','authorise')),
  CONSTRAINT gov_approval_uq UNIQUE (report_id, round, step_no)
);
CREATE INDEX IF NOT EXISTS idx_gov_approval_report ON property.gov_report_approval(report_id, round, step_no);

-- ---- 9. The late-item exception ---------------------------------------------
/**
 * The record that a deadline was missed, and who took responsibility for it.
 *
 * Note what is NOT nullable: the reason, the approver, and the cut-off that was
 * missed. An exception with no reason is a tick-box; an exception with no
 * approver is the thing §3.7 says must not be possible. The approver's position
 * TITLE is snapshotted alongside the id because organisations restructure, and
 * six months later "who signed this off?" must not answer with a title the
 * person did not hold at the time.
 */
CREATE TABLE IF NOT EXISTS property.gov_late_exception (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id            uuid NOT NULL REFERENCES property.gov_meeting(id) ON DELETE CASCADE,
  report_id             uuid REFERENCES property.gov_report(id) ON DELETE CASCADE,
  agenda_item_id        uuid,
  kind                  text NOT NULL DEFAULT 'late_report',
  reason                text NOT NULL,
  cutoff_at             timestamptz NOT NULL,
  requested_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  requested_at          timestamptz NOT NULL DEFAULT now(),
  approved_by_employee_id uuid NOT NULL REFERENCES property.employee(id),
  approver_position_id  uuid REFERENCES property.position(id) ON DELETE SET NULL,
  approver_title        text,
  approved_via          text,
  approved_at           timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_late_kind_chk CHECK (kind IN ('late_report','late_item','notice_of_motion','mayoral_minute','question_with_notice'))
);
CREATE INDEX IF NOT EXISTS idx_gov_late_meeting ON property.gov_late_exception(meeting_id);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gov_report_late_fk') THEN
    ALTER TABLE property.gov_report ADD CONSTRAINT gov_report_late_fk
      FOREIGN KEY (late_exception_id) REFERENCES property.gov_late_exception(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ---- 10. Cross-references to the rest of the platform (§10) -----------------
/**
 * ONE table, not four nullable columns on three tables.
 *
 * §10 wants a report, a resolution or an action to be able to point at a
 * customer, a property, a case, a service request or a COUNCILLOR REQUEST — and
 * a councillor request is itself a service request whose type is kind =
 * 'councillor' (migration 0157), so it is not a separate register either. Every
 * one of those already exists in this database with its own primary key, and
 * this table stores the edge rather than a copy of the record.
 *
 * It is the table that answers §10's "both ways" requirement: given a councillor
 * request, which resolutions arose from it; given a resolution, what it was
 * about.
 */
CREATE TABLE IF NOT EXISTS property.gov_link (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_kind  text NOT NULL,
  source_id    uuid NOT NULL,
  entity_code  text NOT NULL,
  record_id    uuid NOT NULL,
  note         text,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_link_source_chk CHECK (source_kind IN ('report','resolution','action','agenda_item','meeting')),
  CONSTRAINT gov_link_entity_chk CHECK (entity_code IN ('customer','property','service_request','councillor_request','permit','da_application')),
  CONSTRAINT gov_link_uq UNIQUE (source_kind, source_id, entity_code, record_id)
);
CREATE INDEX IF NOT EXISTS idx_gov_link_record ON property.gov_link(entity_code, record_id);

-- ---- 11. Timestamps + audit -------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['report_template','gov_approval_chain','gov_report','gov_report_section'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s
                    FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
  -- §12: "full audit log of every edit, approval and status change". The section
  -- body is included on purpose — an edit to the text of an authorised report is
  -- the exact event this module exists to make impossible to do quietly.
  FOREACH t IN ARRAY ARRAY['gov_report','gov_report_section','gov_report_approval',
                           'gov_late_exception','gov_report_contributor','report_template',
                           'report_template_section','gov_approval_chain','gov_approval_chain_step'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s
                    FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex(''id'', '''')', t);
  END LOOP;
END $$;

COMMENT ON TABLE property.gov_report IS
  'A council report. Authorisation limits are NOT held here — gov_report_approval names a requirement and the service reads property.position (purchase_limit, is_manager, authorises_reports) to see whether the signer meets it.';
COMMENT ON TABLE property.gov_late_exception IS
  'The logged exception that admits a report or item to an agenda after the business-paper cut-off. Signed by a staff profile holding a position with approves_late_items — the GM or their delegate. Without a row here, the service refuses.';
