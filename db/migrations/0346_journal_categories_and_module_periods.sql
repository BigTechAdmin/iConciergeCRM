-- =============================================================================
-- 0346  ONE JOURNAL PROCESS WITH A CATEGORY, AND PERIODS CLOSED MODULE BY MODULE
--
-- Requirements list v0.1, Release 1, M05:
--   WP03.03  one journal process, the category chosen as a field in it;
--   WP03.04  a reason on every journal (enforced in FinanceService);
--   WP03.05  period close behaviour per module: some close by themselves at
--            period end, some are checked for imbalances first and warn rather
--            than block, and some let Finance keep posting after month end;
--   WP03.06  AP, purchasing and GST physically closed while AR, assets, plant
--            and trust stay open for backdated entries until the council rolls
--            the period over;
--   WP03.14  one end-of-period checklist across the modules.
-- =============================================================================

-- ---- 1. Journal categories -------------------------------------------------
CREATE TABLE IF NOT EXISTS property.gl_journal_category (
  code          text PRIMARY KEY,
  name          text NOT NULL,
  description   text,
  allows_control boolean NOT NULL DEFAULT false,
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 100,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gl_journal_category_code_chk CHECK (code ~ '^[a-z][a-z0-9_]{0,29}$')
);
INSERT INTO property.gl_journal_category (code, name, description, allows_control, sort_order) VALUES
  ('general',    'General journal',          'An ordinary adjustment between accounts.', false, 10),
  ('accrual',    'Accrual or prepayment',    'Bringing an expense or income into the right period.', false, 20),
  ('correction', 'Correction',               'Putting right a posting made to the wrong account or amount.', false, 30),
  ('plant',      'Plant journal',            'Plant hire recoveries and plant cost transfers.', false, 40),
  ('allocation', 'Cost allocation',          'Spreading a shared cost across functions.', false, 50),
  ('control',    'Control account journal',  'An adjustment to a control account (rates, debtors, creditors, GST), which ordinary journals cannot reach.', true, 60)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE property.gl_journal ADD COLUMN IF NOT EXISTS category_code text REFERENCES property.gl_journal_category(code);
UPDATE property.gl_journal SET category_code = CASE WHEN source = 'control-journal' THEN 'control' ELSE 'general' END
 WHERE category_code IS NULL AND source IN ('manual', 'control-journal');

DROP TRIGGER IF EXISTS trg_audit_gl_journal_category ON property.gl_journal_category;
CREATE TRIGGER trg_audit_gl_journal_category AFTER INSERT OR UPDATE OR DELETE ON property.gl_journal_category
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('code', '');

-- ---- 2. How each module closes ----------------------------------------------
/* behaviour
     close_with_period   closes when the period is closed, and nothing posts after
     open_until_rollover stays open for backdated entries until the period is
                         rolled over
     auto_close          closes by itself once the period has ended
   check_balance  the module's reconciliation is run before close; an imbalance
                  is a warning recorded on the close, never a block
   finance_after_close  an officer holding finance.postclosed may still post
                  into the module after it has closed */
CREATE TABLE IF NOT EXISTS property.gl_module_period_rule (
  module              text PRIMARY KEY,
  label               text NOT NULL,
  behaviour           text NOT NULL,
  check_balance       boolean NOT NULL DEFAULT false,
  finance_after_close boolean NOT NULL DEFAULT false,
  sort_order          int NOT NULL DEFAULT 100,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gl_module_rule_behaviour_chk CHECK (behaviour IN ('close_with_period', 'open_until_rollover', 'auto_close'))
);
INSERT INTO property.gl_module_period_rule (module, label, behaviour, check_balance, finance_after_close, sort_order) VALUES
  ('gl',            'General ledger journals',         'close_with_period',   false, true,  10),
  ('ap',            'Accounts payable',                'close_with_period',   true,  false, 20),
  ('purchasing',    'Purchasing and stores receipts',  'close_with_period',   false, false, 30),
  ('gst',           'GST and BAS',                     'close_with_period',   false, false, 40),
  ('payroll',       'Payroll',                         'close_with_period',   true,  false, 50),
  ('rates',         'Rates',                           'close_with_period',   true,  false, 60),
  ('ar',            'Debtors, receipting and fees',    'open_until_rollover', true,  false, 70),
  ('trust',         'Trust',                           'open_until_rollover', true,  false, 80),
  ('assets',        'Assets',                          'open_until_rollover', true,  true,  90),
  ('plant',         'Plant',                           'open_until_rollover', false, true,  100),
  ('infringements', 'Infringements',                   'auto_close',          false, false, 110),
  ('inventory',     'Inventory',                       'auto_close',          false, false, 120)
ON CONFLICT (module) DO NOTHING;

/* A module's status in one period. No row means the module follows the period
   itself, which is every period before this migration. */
CREATE TABLE IF NOT EXISTS property.gl_period_module (
  period_id   uuid NOT NULL REFERENCES property.gl_period(id) ON DELETE CASCADE,
  module      text NOT NULL REFERENCES property.gl_module_period_rule(module),
  status      text NOT NULL,
  closed_at   timestamptz,
  closed_by   uuid,
  warning     text,
  PRIMARY KEY (period_id, module),
  CONSTRAINT gl_period_module_status_chk CHECK (status IN ('open', 'closed')),
  CONSTRAINT gl_period_module_closed_chk CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);

ALTER TABLE property.gl_period ADD COLUMN IF NOT EXISTS rolled_over_at timestamptz;
ALTER TABLE property.gl_period ADD COLUMN IF NOT EXISTS rolled_over_by uuid;

/* Every attempt to close, with the checklist as it stood. */
CREATE TABLE IF NOT EXISTS property.gl_period_close_run (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_id   uuid NOT NULL REFERENCES property.gl_period(id) ON DELETE CASCADE,
  action      text NOT NULL,
  checklist   jsonb NOT NULL DEFAULT '[]'::jsonb,
  warnings    int NOT NULL DEFAULT 0,
  run_by      uuid,
  run_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gl_close_run_action_chk CHECK (action IN ('check', 'close', 'rollover', 'reopen', 'auto_close'))
);
CREATE INDEX IF NOT EXISTS idx_gl_close_run_period ON property.gl_period_close_run (period_id, run_at DESC);

DROP TRIGGER IF EXISTS trg_audit_gl_period_module ON property.gl_period_module;
CREATE TRIGGER trg_audit_gl_period_module AFTER INSERT OR UPDATE OR DELETE ON property.gl_period_module
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('period_id,module', '');
DROP TRIGGER IF EXISTS trg_audit_gl_module_period_rule ON property.gl_module_period_rule;
CREATE TRIGGER trg_audit_gl_module_period_rule AFTER INSERT OR UPDATE OR DELETE ON property.gl_module_period_rule
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('module', '');
DROP TRIGGER IF EXISTS trg_audit_gl_period_close_run ON property.gl_period_close_run;
CREATE TRIGGER trg_audit_gl_period_close_run AFTER INSERT ON property.gl_period_close_run
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* The permission to post into a module after it has closed, for those modules
   that allow it, and to sign off a reconciliation. An administrator holds both
   through '*'; any other role is given them in Users and Roles. */

/* Whether a user holds a permission, through their role or a temporary grant,
   matched as the API matches it: the permission itself, its module's wildcard,
   or '*'. Used where a posting deep in a transaction must know whether the
   person posting may post into a closed module. */
CREATE OR REPLACE FUNCTION platform.user_has_permission(p_user uuid, p_perm text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  WITH roles AS (
    SELECT u.role_id FROM platform.app_user u WHERE u.id = p_user AND u.role_id IS NOT NULL AND COALESCE(u.is_active, true)
    UNION
    SELECT g.role_id FROM platform.access_grant g
     WHERE g.user_id = p_user AND g.revoked_at IS NULL AND current_date BETWEEN g.starts_on AND g.ends_on
  )
  SELECT EXISTS (
    SELECT 1 FROM roles r JOIN platform.app_role ar ON ar.id = r.role_id
     WHERE '*' = ANY(ar.permissions) OR p_perm = ANY(ar.permissions)
        OR (split_part(p_perm, '.', 1) || '.*') = ANY(ar.permissions))
$$;

/* Which module a journal belongs to, from the source its ledger gave it. */
CREATE OR REPLACE FUNCTION property.gl_module_of_source(p_source text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_source IN ('ap') THEN 'ap'
    WHEN p_source IN ('stores', 'stocktake') THEN 'inventory'
    WHEN p_source IN ('purchasing', 'procurement', 'receipt-goods') THEN 'purchasing'
    WHEN p_source IN ('bas', 'gst') THEN 'gst'
    WHEN p_source IN ('payroll') THEN 'payroll'
    WHEN p_source IN ('rates', 'rates-levy', 'rates-interest') THEN 'rates'
    WHEN p_source IN ('ar', 'payment', 'payment-refund', 'lgerp-payment', 'venue', 'venue-bond-refund', 'venue-bond-forfeit',
                      'contributions', 'grants', 'certificates', 'permits', 'planning') THEN 'ar'
    WHEN p_source IN ('venue-bond', 'trust') THEN 'trust'
    WHEN p_source IN ('infringements', 'infringement') THEN 'infringements'
    WHEN p_source LIKE 'asset%' OR p_source IN ('borrowings') THEN 'assets'
    WHEN p_source IN ('plant', 'labour', 'fuel') THEN 'plant'
    ELSE 'gl' END
$$;
