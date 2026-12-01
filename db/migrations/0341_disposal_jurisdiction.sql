-- =============================================================================
-- 0341  WHICH STATE'S DISPOSAL AUTHORITIES ARE IN FORCE
--
-- Requirements list v0.1, M03: WP18.09 and WP18.05 (State Records Act
-- retention for a Western Australian council). LGERP has shipped the NSW State
-- Archives authorities; seed 0171 adds the State Records Office of Western
-- Australia's General Retention and Disposal Authority for Local Government
-- Information (DA 2023-005). A council works under one state's authorities, so
-- each authority now says which state it belongs to, and the shipped ones are
-- in force only for a council in that state.
--
-- disposal.apply_jurisdiction() is that rule. It runs after the seed and
-- whenever Council Details changes the council's state. It never takes an
-- authority out of force while records are sentenced against it: those records
-- would be left under an authority that cannot authorise their disposal, so it
-- stays in force and the function says so.
-- =============================================================================

ALTER TABLE disposal.authority ADD COLUMN IF NOT EXISTS jurisdiction text NOT NULL DEFAULT 'NSW';
ALTER TABLE disposal.authority DROP CONSTRAINT IF EXISTS authority_jurisdiction_chk;
ALTER TABLE disposal.authority ADD CONSTRAINT authority_jurisdiction_chk
  CHECK (jurisdiction IN ('NSW', 'VIC', 'QLD', 'WA', 'SA', 'TAS', 'ACT', 'NT'));

CREATE OR REPLACE FUNCTION disposal.apply_jurisdiction()
RETURNS TABLE (number text, status text, note text)
LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE
  j text;
BEGIN
  SELECT upper(coalesce(c.jurisdiction, 'NSW')) INTO j FROM platform.council c ORDER BY c.created_at LIMIT 1;
  j := CASE trim(coalesce(j, 'NSW'))
         WHEN 'WESTERN AUSTRALIA' THEN 'WA' WHEN 'NEW SOUTH WALES' THEN 'NSW' WHEN 'VICTORIA' THEN 'VIC'
         WHEN 'QUEENSLAND' THEN 'QLD' WHEN 'SOUTH AUSTRALIA' THEN 'SA' WHEN 'TASMANIA' THEN 'TAS'
         WHEN 'AUSTRALIAN CAPITAL TERRITORY' THEN 'ACT' WHEN 'NORTHERN TERRITORY' THEN 'NT'
         ELSE trim(coalesce(j, 'NSW')) END;
  RETURN QUERY
  WITH shipped AS (
    SELECT a.id, a.number, a.status AS was, a.jurisdiction,
           EXISTS (SELECT 1 FROM disposal.record_sentence s WHERE s.authority_id = a.id) AS in_use
      FROM disposal.authority a
     WHERE a.is_shipped AND a.status IN ('in_force', 'draft')
  ), decided AS (
    SELECT s.id, s.number, s.was,
           CASE WHEN s.jurisdiction = j THEN 'in_force'
                WHEN s.in_use THEN 'in_force'
                ELSE 'draft' END AS want,
           CASE WHEN s.jurisdiction <> j AND s.in_use
                THEN 'Kept in force: records are sentenced against it, although it is ' || s.jurisdiction || '''s and the council is in ' || j || '.'
                ELSE NULL END AS why
      FROM shipped s
  ), changed AS (
    UPDATE disposal.authority a SET status = d.want, updated_at = now()
      FROM decided d WHERE a.id = d.id AND a.status <> d.want
    RETURNING a.id
  )
  SELECT d.number, d.want, d.why FROM decided d ORDER BY d.number;
END $$;
