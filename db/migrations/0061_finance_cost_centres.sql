-- =============================================================================
-- 0061_finance_cost_centres.sql  —  Cost-centre / function reporting dimension.
--
-- NSW councils report income and expenses by *function* (the Office of Local
-- Government "principal activities" grouping used in Special Schedule 2 and the
-- general-purpose financial statements). This adds that second dimension to the
-- ledger so every posting can be tagged to a function/cost centre, and the books
-- can be reported "by function" — not just by account.
--
-- The dimension is applied at the ENTRY level (each journal line), so a single
-- journal can split across functions. Rates and general-purpose income are left
-- untagged on purpose (they are reported as general-purpose revenue, outside the
-- functional split). AR revenue and AP expenses inherit a default function from
-- their category.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.gl_cost_centre (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  kind        text NOT NULL DEFAULT 'function',   -- function | cost_centre
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_glcostcentre_ts BEFORE INSERT OR UPDATE ON property.gl_cost_centre FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- the second dimension on each ledger line
ALTER TABLE property.gl_entry ADD COLUMN IF NOT EXISTS cost_centre_id uuid REFERENCES property.gl_cost_centre(id);
CREATE INDEX IF NOT EXISTS idx_gl_entry_cost_centre ON property.gl_entry (cost_centre_id);

-- default function on AR/AP categories, so subledger postings inherit one
ALTER TABLE property.ar_debtor_category   ADD COLUMN IF NOT EXISTS cost_centre_id uuid REFERENCES property.gl_cost_centre(id);
ALTER TABLE property.ap_creditor_category ADD COLUMN IF NOT EXISTS cost_centre_id uuid REFERENCES property.gl_cost_centre(id);

-- The standard NSW Local Government functions / principal activities
-- (OLG Code of Accounting Practice, Special Schedule 2). Councils can edit these.
INSERT INTO property.gl_cost_centre (code, name, kind, sort_order) VALUES
  ('GOV',  'Governance',                            'function', 10),
  ('ADMIN','Administration',                        'function', 20),
  ('ORDER','Public Order & Safety',                 'function', 30),
  ('HEALTH','Health',                               'function', 40),
  ('ENV',  'Environment',                           'function', 50),
  ('COMM', 'Community Services & Education',         'function', 60),
  ('HOUS', 'Housing & Community Amenities',          'function', 70),
  ('WATER','Water Supply',                          'function', 80),
  ('SEWER','Sewerage Services',                     'function', 90),
  ('RECR', 'Recreation & Culture',                  'function', 100),
  ('MINE', 'Mining, Manufacturing & Construction',  'function', 110),
  ('TRANS','Transport & Communication',             'function', 120),
  ('ECON', 'Economic Affairs',                      'function', 130)
ON CONFLICT (code) DO NOTHING;
