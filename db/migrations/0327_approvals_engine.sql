/* =============================================================================
 * 0327 THE APPROVALS ENGINE: who may decide, by what right, and what happens
 *      when they do not.
 *
 * Requirements list v0.1, Release 1, module M01, second block: WP04.06,
 * WP04.07, WP04.10 (raising and approving), WP04.12, WP04.17 (second person
 * sign-off), WF-E1 to WF-E7 (paths, reminders, escalation, return for
 * correction, planned delegations, bulk approval, notifications).
 *
 * BEFORE THIS, an approval named a position and anybody who could open the
 * Approvals screen could decide it. The position was a label. The incumbent,
 * the acting delegate and the purchase limit were shown and never checked, and
 * the officer who raised a request could approve it a second later.
 *
 * Idempotent: every statement is guarded.
 * ===========================================================================*/

-- ---- 1. KINDS ARE THE COUNCIL'S, NOT A CHECK CONSTRAINT ---------------------
/* The kinds were a CHECK constraint, so a council wanting "plant requisition"
   or "journal" needed a release. A kind is now a row with its own path: who it
   goes to first, when a second person has to sign as well, how long the
   approver has, and who it goes to when they have not acted. */
CREATE TABLE IF NOT EXISTS property.approval_kind (
  code                     text PRIMARY KEY,
  label                    text NOT NULL,
  is_active                boolean NOT NULL DEFAULT true,
  is_system                boolean NOT NULL DEFAULT false,
  -- the first approver: the requester's manager, a named position, or the
  -- first position up the reporting line whose purchase limit covers the amount
  route_rule               text NOT NULL DEFAULT 'manager',
  route_position_id        uuid REFERENCES property.position(id) ON DELETE SET NULL,
  -- the second person, by rule: over this amount, a second step is added
  second_over              numeric,
  second_rule              text NOT NULL DEFAULT 'next_level',
  second_position_id       uuid REFERENCES property.position(id) ON DELETE SET NULL,
  -- time: days to decide, then a reminder the day before, then escalation
  due_days                 integer NOT NULL DEFAULT 3,
  remind_before_hours      integer NOT NULL DEFAULT 24,
  escalate_after_days      integer,
  escalate_rule            text NOT NULL DEFAULT 'next_level',
  escalate_position_id     uuid REFERENCES property.position(id) ON DELETE SET NULL,
  -- bulk approval holds back anything at or over this amount
  bulk_hold_over           numeric,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  updated_by               uuid,
  CONSTRAINT approval_kind_code_chk    CHECK (code ~ '^[a-z][a-z0-9_]{1,40}$'),
  CONSTRAINT approval_kind_route_chk   CHECK (route_rule IN ('manager','position','purchase_limit')),
  CONSTRAINT approval_kind_second_chk  CHECK (second_rule IN ('next_level','position')),
  CONSTRAINT approval_kind_escal_chk   CHECK (escalate_rule IN ('next_level','position')),
  CONSTRAINT approval_kind_due_chk     CHECK (due_days BETWEEN 1 AND 60),
  CONSTRAINT approval_kind_remind_chk  CHECK (remind_before_hours BETWEEN 0 AND 336),
  CONSTRAINT approval_kind_esc_days    CHECK (escalate_after_days IS NULL OR escalate_after_days BETWEEN 0 AND 60),
  CONSTRAINT approval_kind_pos_chk     CHECK (route_rule <> 'position' OR route_position_id IS NOT NULL)
);

INSERT INTO property.approval_kind (code, label, is_system, route_rule, escalate_after_days)
VALUES ('leave', 'Leave', true, 'manager', 2),
       ('timesheet', 'Timesheet', true, 'manager', 2),
       ('purchase', 'Purchase', true, 'purchase_limit', 3),
       ('recruitment', 'Recruitment', true, 'manager', 5),
       ('higher_duties', 'Higher duties', true, 'manager', 3),
       ('variation', 'Contract variation', true, 'manager', 5),
       ('other', 'Other', true, 'manager', NULL)
ON CONFLICT (code) DO NOTHING;

-- Any kind already in use that the list above did not name keeps working.
INSERT INTO property.approval_kind (code, label, is_system)
SELECT DISTINCT a.kind, initcap(replace(a.kind, '_', ' ')), true
  FROM property.approval_request a
 WHERE a.kind ~ '^[a-z][a-z0-9_]{1,40}$'
ON CONFLICT (code) DO NOTHING;

ALTER TABLE property.approval_request DROP CONSTRAINT IF EXISTS approval_kind_chk;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approval_request_kind_fk') THEN
    ALTER TABLE property.approval_request
      ADD CONSTRAINT approval_request_kind_fk FOREIGN KEY (kind) REFERENCES property.approval_kind(code);
  END IF;
END $$;

-- ---- 2. THE REQUEST CARRIES ITS STEP, ITS ROUTE AND HOW IT WAS DECIDED -------
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS step              integer NOT NULL DEFAULT 1;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS steps             integer NOT NULL DEFAULT 1;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS first_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS second_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS first_decided_by  uuid;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS first_decided_at  timestamptz;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS first_decided_via text;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS decided_via       text;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS decided_as        text;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS returned_at       timestamptz;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS return_reason     text;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS times_returned    integer NOT NULL DEFAULT 0;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS reminded_at       timestamptz;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS escalated_at      timestamptz;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS escalated_from_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL;

ALTER TABLE property.approval_request DROP CONSTRAINT IF EXISTS approval_status_chk;
ALTER TABLE property.approval_request
  ADD CONSTRAINT approval_status_chk CHECK (status IN ('pending','approved','declined','withdrawn','returned'));
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approval_request_step_chk') THEN
    ALTER TABLE property.approval_request
      ADD CONSTRAINT approval_request_step_chk CHECK (step >= 1 AND steps >= 1 AND step <= steps AND steps <= 2);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approval_request_via_chk') THEN
    ALTER TABLE property.approval_request
      ADD CONSTRAINT approval_request_via_chk CHECK (
        (decided_via IS NULL OR decided_via IN ('self','position_delegate','acting_delegate','planned_delegation','override','raiser_with_reason'))
        AND (first_decided_via IS NULL OR first_decided_via IN ('self','position_delegate','acting_delegate','planned_delegation','override','raiser_with_reason')));
  END IF;
END $$;
UPDATE property.approval_request SET first_position_id = approver_position_id
 WHERE first_position_id IS NULL AND approver_position_id IS NOT NULL;

/* Requests already waiting when this is installed are not chased.
   Without this, the first reminder sweep after an upgrade would email every
   approver about every request in the backlog at once, and escalate every
   overdue one to the next level up, which is a change of route nobody chose.
   They stay in the inbox, marked overdue as before, and are decided by hand.
   Anything raised, resubmitted or returned from now on is chased normally. */
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS auto_chase boolean NOT NULL DEFAULT true;
UPDATE property.approval_request SET auto_chase = false WHERE status = 'pending';
/* Every module that raises an approval (timesheets, HR forms, contract
   variations, the inbox itself) writes approver_position_id. The first
   approver is remembered from it here, once, so a request returned and
   resubmitted goes back to whoever it first went to, whichever module
   raised it. */
CREATE OR REPLACE FUNCTION property.approval_request_first_position() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.first_position_id IS NULL THEN NEW.first_position_id := NEW.approver_position_id; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_approval_first_position ON property.approval_request;
CREATE TRIGGER trg_approval_first_position BEFORE INSERT ON property.approval_request
  FOR EACH ROW EXECUTE FUNCTION property.approval_request_first_position();
CREATE INDEX IF NOT EXISTS idx_approval_pending_due ON property.approval_request (due_at) WHERE status = 'pending';

-- ---- 3. THE HISTORY OF ONE REQUEST, in the words an approver uses -----------
/* The audit trail already has every column change. This is the other thing:
   the story of the request as a person tells it (raised, returned with this
   reason, resubmitted, escalated because nobody acted, approved by the acting
   Director while the Director was on leave). */
CREATE TABLE IF NOT EXISTS property.approval_event (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  approval_id    uuid NOT NULL REFERENCES property.approval_request(id) ON DELETE CASCADE,
  at             timestamptz NOT NULL DEFAULT now(),
  action         text NOT NULL,
  step           integer,
  actor_user_id  uuid,
  actor_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  actor_name     text,
  via            text,
  position_title text,
  to_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL,
  note           text,
  CONSTRAINT approval_event_action_chk CHECK (action IN
    ('raised','approved_step','approved','declined','returned','resubmitted','withdrawn',
     'escalated','reminded','notified','held_back'))
);
CREATE INDEX IF NOT EXISTS idx_approval_event_req ON property.approval_event (approval_id, at);

-- ---- 4. PLANNED DELEGATIONS (WF-E5) -----------------------------------------
/* "I am away from the 3rd to the 14th; Sam decides my approvals, up to
   $20,000, leave and timesheets only." Set ahead of time by the person going
   away, or by an administrator for them. It sits beside the two standing-in
   arrangements LGERP already had (the acting employee on the profile and the
   acting delegate position) and is checked with them. */
CREATE TABLE IF NOT EXISTS property.approval_delegation (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_employee_id  uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  to_employee_id    uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  starts_on         date NOT NULL,
  ends_on           date NOT NULL,
  kinds             text[],
  max_amount        numeric,
  reason            text,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  revoked_at        timestamptz,
  revoked_by        uuid,
  CONSTRAINT approval_delegation_people_chk CHECK (from_employee_id <> to_employee_id),
  CONSTRAINT approval_delegation_dates_chk  CHECK (ends_on >= starts_on AND ends_on <= starts_on + 366),
  CONSTRAINT approval_delegation_amount_chk CHECK (max_amount IS NULL OR max_amount >= 0)
);
CREATE INDEX IF NOT EXISTS idx_approval_delegation_to ON property.approval_delegation (to_employee_id) WHERE revoked_at IS NULL;

-- ---- 5. A TIMESHEET THAT WAS SENT BACK SAYS WHY -----------------------------
ALTER TABLE property.timesheet ADD COLUMN IF NOT EXISTS returned_reason text;
ALTER TABLE property.timesheet ADD COLUMN IF NOT EXISTS returned_at     timestamptz;

-- ---- 6. PURCHASING RECORDS BY WHAT RIGHT IT WAS APPROVED --------------------
ALTER TABLE property.purchase_requisition ADD COLUMN IF NOT EXISTS approved_via      text;
ALTER TABLE property.purchase_requisition ADD COLUMN IF NOT EXISTS approved_position text;
ALTER TABLE property.purchase_requisition ADD COLUMN IF NOT EXISTS approval_reason   text;
ALTER TABLE property.purchase_order ADD COLUMN IF NOT EXISTS first_approved_via      text;
ALTER TABLE property.purchase_order ADD COLUMN IF NOT EXISTS first_approved_position text;
ALTER TABLE property.purchase_order ADD COLUMN IF NOT EXISTS approval_reason         text;

-- ---- 7. AUDITED ---------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_audit_approval_kind') THEN
    CREATE TRIGGER trg_audit_approval_kind AFTER INSERT OR UPDATE OR DELETE ON property.approval_kind
      FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_audit_approval_delegation') THEN
    CREATE TRIGGER trg_audit_approval_delegation AFTER INSERT OR UPDATE OR DELETE ON property.approval_delegation
      FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
END $$;
