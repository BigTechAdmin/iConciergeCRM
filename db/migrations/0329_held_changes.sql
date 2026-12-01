-- =============================================================================
-- 0329  CHANGES HELD FOR APPROVAL
--
-- Requirements list v0.1, Release 1, M01: WP04.08 (payroll master data),
-- WP04.09 (position changes), WP04.11 (capitalisation as a reviewed,
-- approved step), WP04.20 (write-offs), WP04.21 (supplier bank details).
--
-- One mechanism for all five. When a council has switched a control on, the
-- change an officer saves is not written. It is kept here, with what the
-- record said before and what it will say after, and a request is raised in
-- the approvals engine. When the request is approved the change is applied,
-- in the same transaction as the decision, by the module that owns the
-- record. Declined or withdrawn, it is never applied, and the record is as it
-- was. Each control is a council setting and every one ships switched OFF,
-- because switching one on changes how somebody works every day.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.held_change (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          text NOT NULL,
  record_id     uuid NOT NULL,
  record_label  text,
  summary       text NOT NULL,
  before        jsonb NOT NULL DEFAULT '{}'::jsonb,
  after         jsonb NOT NULL DEFAULT '{}'::jsonb,
  amount        numeric(14,2),
  approval_id   uuid REFERENCES property.approval_request(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'pending',
  raised_by     uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz,
  applied_by    uuid,
  CONSTRAINT held_change_kind_chk CHECK (kind IN ('payroll_change','position_change','supplier_bank','write_off','capitalisation')),
  CONSTRAINT held_change_status_chk CHECK (status IN ('pending','applied','declined','withdrawn'))
);
CREATE INDEX IF NOT EXISTS idx_held_change_record ON property.held_change (kind, record_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_held_change_approval ON property.held_change (approval_id);
COMMENT ON TABLE property.held_change IS
  'A change saved by an officer and held until it is approved (payroll master data, a position, supplier bank details, a write-off, a capitalisation). Applied by the owning module when its approval request is approved.';

/* ONE CHANGE WAITING PER RECORD AND KIND. Two held changes to the same
   employee's bank details, approved in the wrong order, would leave the older
   one in force. The second save is refused instead, and says which request
   is already waiting. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_held_change_pending ON property.held_change (kind, record_id) WHERE status = 'pending';

INSERT INTO property.approval_kind (code, label, is_system, route_rule, due_days, escalate_after_days)
VALUES ('payroll_change',  'Payroll details change', true, 'manager', 2, 2),
       ('position_change', 'Position change',        true, 'manager', 3, 3),
       ('supplier_bank',   'Supplier bank details',  true, 'manager', 1, 1),
       ('write_off',       'Debt write-off',         true, 'purchase_limit', 3, 3),
       ('capitalisation',  'Asset capitalisation',   true, 'manager', 5, 5)
ON CONFLICT (code) DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_held_change ON property.held_change;
CREATE TRIGGER trg_audit_held_change AFTER INSERT OR UPDATE OR DELETE ON property.held_change
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
