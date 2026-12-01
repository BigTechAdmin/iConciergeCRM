-- =============================================================================
-- 0067_subdivision_proposals.sql  —  Subdivision / Consolidation Proposals.
--
-- Before a subdivision is registered, a council records a PROPOSAL: the proposed
-- plan (title type, plan number, subdivision name, lot range), the development
-- consent it's under, and the parent titles being subdivided. The proposal can
-- then be executed — creating the new parcels + properties — and the operator can
-- optionally raise a rates assessment for each new parcel.
--
--   * lookups PROPOSED_PLAN_TITLE_TYPE + SUBDIVISION_CONSENT_TYPE
--   * subdivision_proposal          — the proposal header (screenshot i_pr050)
--   * subdivision_proposal_parent   — the "Other Parent Titles" list
-- =============================================================================

-- --- Lookups -----------------------------------------------------------------
INSERT INTO meta.lookup_set (code, name, is_system) VALUES
  ('PROPOSED_PLAN_TITLE_TYPE', 'Proposed Plan Title Type', true),
  ('SUBDIVISION_CONSENT_TYPE', 'Subdivision Consent Type', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls
JOIN (VALUES
  ('1',  'Lot/Sec/Por/Sheet',   10),
  ('10', 'Reserve',             20),
  ('11', 'Crown Lease',         30),
  ('50', 'Proposed Subdivision',40),
  ('99', 'Other',               50)
) AS v(code, label, ord) ON true
WHERE ls.code = 'PROPOSED_PLAN_TITLE_TYPE'
ON CONFLICT (lookup_set_id, code) DO NOTHING;

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls
JOIN (VALUES
  ('DA',   'Development Consent (DA)',            10),
  ('CDC',  'Complying Development Certificate',   20),
  ('SC',   'Subdivision Certificate',             30),
  ('STRATA','Strata Certificate',                 40),
  ('OTHER','Other',                               50)
) AS v(code, label, ord) ON true
WHERE ls.code = 'SUBDIVISION_CONSENT_TYPE'
ON CONFLICT (lookup_set_id, code) DO NOTHING;

-- --- Proposal header ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.subdivision_proposal (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_number         text UNIQUE NOT NULL,
  kind                    text NOT NULL DEFAULT 'subdivision',   -- subdivision | consolidation
  proposed_plan_title_type_id uuid REFERENCES meta.lookup_value(id),  -- PROPOSED_PLAN_TITLE_TYPE
  consent_type_id         uuid REFERENCES meta.lookup_value(id),      -- SUBDIVISION_CONSENT_TYPE
  consent_year            int,
  consent_number          text,
  consent_part            text,
  proposed_plan_number    text,
  subdivision_name        text,
  number_of_lots          int,
  start_lot_number        int,
  end_lot_number          int,
  parcel_attribute_title_parcel_id uuid REFERENCES property.parcel(id),  -- the primary parent parcel
  status                  text NOT NULL DEFAULT 'draft',   -- draft | registered | cancelled
  registered_transaction_id uuid REFERENCES property.parcel_transaction(id),
  effective_date          date,
  notes                   text,
  created_by              uuid,
  updated_by              uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_subprop_status ON property.subdivision_proposal (status);

-- --- Other parent titles -----------------------------------------------------
CREATE TABLE IF NOT EXISTS property.subdivision_proposal_parent (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id     uuid NOT NULL REFERENCES property.subdivision_proposal(id) ON DELETE CASCADE,
  parcel_id       uuid REFERENCES property.parcel(id),
  parcel_number   text,
  formatted_title text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (proposal_id, parcel_id)
);
CREATE INDEX IF NOT EXISTS idx_subprop_parent ON property.subdivision_proposal_parent (proposal_id);

-- Proposal number sequence.
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits)
VALUES ('SUBDIVISION_PROPOSAL', 'Subdivision Proposal Number', 'PP', 1000, 0)
ON CONFLICT (code) DO NOTHING;

-- Timestamp triggers.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subdivision_proposal'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
END $$;
