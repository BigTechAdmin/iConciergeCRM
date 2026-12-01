-- =============================================================================
-- 0504  COMMUNITY GRANTS THE COUNCIL GIVES (build 42; digital services platform
--       gaps, GRT-01 to GRT-04)
--
-- The Grants module already records grants the council RECEIVES, and a grant
-- the council PROVIDES as a grant_award with direction 'provided', paid as an
-- Accounts Payable bill to the recipient's creditor record. This adds the part
-- before and around that: programs and rounds, applications from community
-- groups in the resident app, eligibility, assessment panels with conflict of
-- interest and moderation, approval, and the award's agreement, milestones,
-- progress reports and acquittal. It reuses rather than copies:
--   * applicant organisations: property.community_organisation (the stakeholder
--     register), with an ABN, incorporation and its creditor and debtor records
--   * the money: grant_award (direction 'provided') and GrantsService.payProvided
--     for every milestone payment; Receivables invoices for unspent refunds
--   * application questions: Form Builder screens (meta.screen, resident facing)
--   * documents: property.attachment, with a new register 'grant_application'
--   * funding agreements: property.document_template, with grant merge fields
--   * approval by council resolution: property.gov_meeting
-- Add-only.
-- =============================================================================

-- ---- Applicant organisations: the stakeholder register, with what a grant needs
ALTER TABLE property.community_organisation ADD COLUMN IF NOT EXISTS abn text;
ALTER TABLE property.community_organisation ADD COLUMN IF NOT EXISTS incorporation_number text;
ALTER TABLE property.community_organisation ADD COLUMN IF NOT EXISTS ap_creditor_id uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL;
ALTER TABLE property.community_organisation ADD COLUMN IF NOT EXISTS ar_debtor_id uuid REFERENCES property.ar_debtor(id) ON DELETE SET NULL;

-- Members of an organisation who use the resident app for it.
CREATE TABLE IF NOT EXISTS property.cgrant_org_member (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id  uuid NOT NULL REFERENCES property.community_organisation(id) ON DELETE CASCADE,
  customer_id      uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  invited_email    text,
  role             text NOT NULL DEFAULT 'member' CHECK (role IN ('owner','member')),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','removed')),
  invited_by       uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  accepted_at      timestamptz,
  removed_at       timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_cgrant_member ON property.cgrant_org_member (organisation_id, customer_id) WHERE customer_id IS NOT NULL AND status <> 'removed';
CREATE INDEX IF NOT EXISTS ix_cgrant_member_customer ON property.cgrant_org_member (customer_id) WHERE status = 'active';

-- ---- Programs and rounds (GRT-01) -------------------------------------------
CREATE TABLE IF NOT EXISTS property.cgrant_program (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  description text,
  expense_account_code text NOT NULL DEFAULT '5600',
  is_active   boolean NOT NULL DEFAULT true,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.cgrant_round (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  program_id       uuid NOT NULL REFERENCES property.cgrant_program(id) ON DELETE CASCADE,
  code             text NOT NULL UNIQUE,
  name             text NOT NULL,
  description      text,
  opens_at         timestamptz,
  closes_at        timestamptz,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','open','closed','assessing','decided','finalised','cancelled')),
  access           text NOT NULL DEFAULT 'public' CHECK (access IN ('public','invited','internal')),
  total_budget     numeric(14,2) NOT NULL DEFAULT 0,
  min_request      numeric(14,2),
  max_request      numeric(14,2),
  form_key         text,
  eligibility      jsonb NOT NULL DEFAULT '{}'::jsonb,
  approval_route   text NOT NULL DEFAULT 'delegate' CHECK (approval_route IN ('delegate','council')),
  score_max        integer NOT NULL DEFAULT 10 CHECK (score_max BETWEEN 1 AND 100),
  spread_flag_pct  numeric(5,2) NOT NULL DEFAULT 20,
  assessment_due   date,
  acquittal_months integer NOT NULL DEFAULT 12,
  agreement_template_id uuid REFERENCES property.document_template(id) ON DELETE SET NULL,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.cgrant_round_category (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id  uuid NOT NULL REFERENCES property.cgrant_round(id) ON DELETE CASCADE,
  name      text NOT NULL,
  budget    numeric(14,2) NOT NULL DEFAULT 0,
  sort_order integer NOT NULL DEFAULT 100
);

CREATE TABLE IF NOT EXISTS property.cgrant_criterion (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id    uuid NOT NULL REFERENCES property.cgrant_round(id) ON DELETE CASCADE,
  name        text NOT NULL,
  description text,
  weight      numeric(6,2) NOT NULL DEFAULT 1 CHECK (weight > 0),
  sort_order  integer NOT NULL DEFAULT 100
);

CREATE TABLE IF NOT EXISTS property.cgrant_round_invite (
  round_id        uuid NOT NULL REFERENCES property.cgrant_round(id) ON DELETE CASCADE,
  organisation_id uuid NOT NULL REFERENCES property.community_organisation(id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (round_id, organisation_id)
);

-- The panel for a round: assessors and the chair.
CREATE TABLE IF NOT EXISTS property.cgrant_panel_member (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id  uuid NOT NULL REFERENCES property.cgrant_round(id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  role      text NOT NULL DEFAULT 'assessor' CHECK (role IN ('assessor','chair')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (round_id, user_id)
);

-- ---- Applications (GRT-02) ---------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS meta.seq_cgrant_application;
CREATE SEQUENCE IF NOT EXISTS meta.seq_cgrant_award;

CREATE TABLE IF NOT EXISTS property.cgrant_application (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference           text UNIQUE,
  round_id            uuid NOT NULL REFERENCES property.cgrant_round(id),
  organisation_id     uuid NOT NULL REFERENCES property.community_organisation(id),
  category_id         uuid REFERENCES property.cgrant_round_category(id) ON DELETE SET NULL,
  customer_id         uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  project_title       text NOT NULL,
  summary             text,
  amount_requested    numeric(14,2) NOT NULL DEFAULT 0,
  project_start       date,
  project_end         date,
  answers             jsonb NOT NULL DEFAULT '{}'::jsonb,
  form_submission_id  uuid,
  language            text,
  channel             text NOT NULL DEFAULT 'portal' CHECK (channel IN ('portal','staff','migrated')),
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','withdrawn','ineligible','eligible','in_assessment','assessed','recommended','not_recommended','approved','declined','awarded','completed')),
  eligibility_note    text,
  eligibility_by      uuid,
  eligibility_at      timestamptz,
  average_score       numeric(6,2),
  moderated_score     numeric(6,2),
  moderation_reason   text,
  moderated_by        uuid,
  moderated_at        timestamptz,
  spread              numeric(6,2),
  spread_flagged      boolean NOT NULL DEFAULT false,
  rank                integer,
  recommendation      text CHECK (recommendation IN ('fund','partial','not_fund')),
  recommended_amount  numeric(14,2),
  recommendation_note text,
  decision            text CHECK (decision IN ('approved','declined')),
  decision_route      text CHECK (decision_route IN ('delegate','council')),
  decision_by         uuid,
  decision_at         timestamptz,
  decision_note       text,
  gov_meeting_id      uuid REFERENCES property.gov_meeting(id) ON DELETE SET NULL,
  resolution_ref      text,
  submitted_at        timestamptz,
  withdrawn_at        timestamptz,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_cgrant_app_round ON property.cgrant_application (round_id, status);
CREATE INDEX IF NOT EXISTS ix_cgrant_app_org ON property.cgrant_application (organisation_id);

CREATE TABLE IF NOT EXISTS property.cgrant_event (
  id              bigserial PRIMARY KEY,
  application_id  uuid NOT NULL REFERENCES property.cgrant_application(id) ON DELETE CASCADE,
  kind            text NOT NULL,
  note            text,
  detail          jsonb,
  by_user         uuid,
  by_customer     boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_cgrant_event_app ON property.cgrant_event (application_id, created_at);

-- ---- Assessment (GRT-03) -----------------------------------------------------
CREATE TABLE IF NOT EXISTS property.cgrant_assignment (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id   uuid NOT NULL REFERENCES property.cgrant_application(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  due_date         date,
  status           text NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','declared','conflict','scored','withdrawn')),
  conflict         boolean,
  conflict_note    text,
  declared_at      timestamptz,
  overall_comment  text,
  weighted_score   numeric(6,2),
  submitted_at     timestamptz,
  reminded_on      date,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (application_id, user_id)
);
CREATE INDEX IF NOT EXISTS ix_cgrant_assignment_user ON property.cgrant_assignment (user_id, status);

CREATE TABLE IF NOT EXISTS property.cgrant_score (
  assignment_id  uuid NOT NULL REFERENCES property.cgrant_assignment(id) ON DELETE CASCADE,
  criterion_id   uuid NOT NULL REFERENCES property.cgrant_criterion(id) ON DELETE CASCADE,
  score          numeric(6,2) NOT NULL,
  comment        text,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (assignment_id, criterion_id)
);

-- Every score and every change to one, kept (the audit the requirement asks for).
CREATE TABLE IF NOT EXISTS property.cgrant_score_history (
  id             bigserial PRIMARY KEY,
  assignment_id  uuid NOT NULL REFERENCES property.cgrant_assignment(id) ON DELETE CASCADE,
  criterion_id   uuid REFERENCES property.cgrant_criterion(id) ON DELETE SET NULL,
  old_score      numeric(6,2),
  new_score      numeric(6,2),
  comment        text,
  changed_by     uuid,
  changed_at     timestamptz NOT NULL DEFAULT now()
);

-- ---- Funding (GRT-04) --------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.cgrant_award (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference          text UNIQUE,
  application_id     uuid NOT NULL UNIQUE REFERENCES property.cgrant_application(id),
  grant_award_id     uuid REFERENCES property.grant_award(id) ON DELETE SET NULL,
  amount             numeric(14,2) NOT NULL CHECK (amount > 0),
  conditions         text,
  agreement_body     text,
  agreement_issued_at timestamptz,
  agreement_accepted_at timestamptz,
  customer_id        uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  acquittal_due      date,
  status             text NOT NULL DEFAULT 'offered' CHECK (status IN ('offered','accepted','active','acquitted','closed','cancelled')),
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.cgrant_milestone (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  award_id         uuid NOT NULL REFERENCES property.cgrant_award(id) ON DELETE CASCADE,
  seq              integer NOT NULL,
  name             text NOT NULL,
  due_date         date,
  amount           numeric(14,2) NOT NULL CHECK (amount > 0),
  requires_report  boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','paid','cancelled')),
  ap_invoice_id    uuid,
  bill_number      text,
  paid_at          timestamptz,
  paid_by          uuid,
  UNIQUE (award_id, seq)
);

CREATE TABLE IF NOT EXISTS property.cgrant_report (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  award_id          uuid NOT NULL REFERENCES property.cgrant_award(id) ON DELETE CASCADE,
  kind              text NOT NULL CHECK (kind IN ('progress','acquittal')),
  customer_id       uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  body              text,
  amount_spent      numeric(14,2),
  status            text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','accepted','returned')),
  review_note       text,
  reviewed_by       uuid,
  reviewed_at       timestamptz,
  unspent_amount    numeric(14,2),
  refund_invoice_id uuid,
  refund_invoice_number text,
  submitted_at      timestamptz NOT NULL DEFAULT now()
);

-- ---- Timestamps and the audit trail on every table ---------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cgrant_program','cgrant_round','cgrant_application','cgrant_award'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['cgrant_org_member','cgrant_program','cgrant_round','cgrant_round_category','cgrant_criterion','cgrant_round_invite',
                           'cgrant_panel_member','cgrant_application','cgrant_assignment','cgrant_score','cgrant_award','cgrant_milestone','cgrant_report'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

-- ---- The records classification placeholder for the application file --------
INSERT INTO platform.record_class_map (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
SELECT 'grant_application', NULL, 'Community grant application', NULL, 'council', 'Community grant {ref}',
  'Placeholder, and the disposal class is deliberately empty like every other register. '
  || 'This register is THE COMMUNITY GRANT FILE: the application and its supporting documents (incorporation '
  || 'certificate, insurance, quotes, budget), the assessment, the decision, the funding agreement, progress '
  || 'reports and the acquittal. Map it to the class your council uses for grants it gives under its retention '
  || 'and disposal authority; an unsuccessful application and a funded one are often kept for different periods.'
WHERE NOT EXISTS (SELECT 1 FROM platform.record_class_map WHERE register_code = 'grant_application' AND document_type IS NULL);

-- ---- A starting funding agreement template, in the council's own words to change
INSERT INTO property.document_template (name, category, body, is_active)
SELECT 'Community grant funding agreement', 'Community grant',
  '<h1>Funding agreement {{award_reference}}</h1>'
  || '<p>This agreement is between {{council_name}} and <b>{{organisation}}</b>{{organisation_abn}} for the project <b>{{project_title}}</b>, funded under {{program}}, {{round}}.</p>'
  || '<p>The council will provide <b>{{amount}}</b>, paid as follows:</p>{{milestones}}'
  || '<h2>Conditions</h2><p>{{conditions}}</p>'
  || '<p>The organisation will report on progress when asked and give an acquittal of how the money was spent by <b>{{acquittal_due}}</b>. Money not spent on the project is to be returned to the council.</p>'
  || '<p>Accepted for {{organisation}} by the person who accepts this agreement in the council''s app, on the date recorded with it.</p>',
  true
WHERE NOT EXISTS (SELECT 1 FROM property.document_template WHERE name = 'Community grant funding agreement');

-- ---- Reporting --------------------------------------------------------------
INSERT INTO reporting.catalogue (view_name, source, description, columns) VALUES
  ('cgrant_round', 'property.cgrant_round', 'Community grant rounds the council runs: dates, status, access and budget.',
     ARRAY['id','program_id','code','name','opens_at','closes_at','status','access','total_budget','min_request','max_request','approval_route','assessment_due','created_at']),
  ('cgrant_application', 'property.cgrant_application', 'Community grant applications: round, organisation, category, amount, status, scores, recommendation and decision. No answers or documents.',
     ARRAY['id','reference','round_id','organisation_id','category_id','amount_requested','channel','status','average_score','moderated_score','spread','spread_flagged','rank','recommendation','recommended_amount','decision','decision_route','decision_at','submitted_at','created_at']),
  ('cgrant_award', 'property.cgrant_award', 'Community grant awards: amount, status and the grant register entry that pays them.',
     ARRAY['id','reference','application_id','grant_award_id','amount','acquittal_due','status','agreement_issued_at','agreement_accepted_at','created_at']),
  ('cgrant_milestone', 'property.cgrant_milestone', 'Community grant payment milestones and when each was paid.', ARRAY['id','award_id','seq','name','due_date','amount','status','bill_number','paid_at'])
ON CONFLICT (view_name) DO UPDATE SET source = EXCLUDED.source, description = EXCLUDED.description, columns = EXCLUDED.columns;
SELECT * FROM reporting.rebuild_views();

-- Migrated history (GRT-04): the amount a past application was awarded in the
-- previous system, kept as a record. Applications decided here carry their
-- award in property.cgrant_award instead.
ALTER TABLE property.cgrant_application ADD COLUMN IF NOT EXISTS awarded_amount numeric(14,2);
