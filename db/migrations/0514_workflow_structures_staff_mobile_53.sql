-- =============================================================================
-- 0514 (build 53, Changes for Claude version 16)
--
--   1  Any structure can drive a workflow. Service Requests chooses the
--      structure its routing, escalation and visibility follow (the operational
--      structure unless another is chosen); approvals already chose theirs per
--      kind (approval_kind.structure_id, build 46), and both are now set in one
--      place on People & Payroll, Structures.
--   2  The staff mobile view: which modules it offers (staff_mobile_module).
--
-- Add-only: CREATE TABLE IF NOT EXISTS, CREATE OR REPLACE.
-- =============================================================================

-- ---- 1. THE STRUCTURE EACH WORKFLOW FOLLOWS --------------------------------
CREATE TABLE IF NOT EXISTS property.workflow_structure (
  area          text PRIMARY KEY CHECK (area IN ('service_requests')),
  structure_id  uuid REFERENCES property.org_structure(id) ON DELETE SET NULL,
  updated_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- The structure a workflow area follows: the one chosen for it, if it is still
-- in use, else the operational structure.
CREATE OR REPLACE FUNCTION property.workflow_structure(p_area text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT w.structure_id FROM property.workflow_structure w JOIN property.org_structure s ON s.id = w.structure_id AND s.is_active WHERE w.area = p_area),
    property.operational_structure())
$$;

-- Where an officer sits in a given structure: the unit of their position (the
-- operational structure), the unit they manage there, or the unit they are
-- placed in there.
CREATE OR REPLACE FUNCTION property.user_org_unit_in(p_user uuid, p_structure uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT p.org_unit_id FROM property.employee e JOIN property.position p ON p.id = e.position_id
       JOIN property.org_unit u ON u.id = p.org_unit_id
      WHERE e.app_user_id = p_user AND e.status <> 'terminated' AND u.structure_id = p_structure
      ORDER BY e.start_date DESC NULLS LAST LIMIT 1),
    (SELECT u.id FROM property.employee e JOIN property.org_unit u ON u.manager_position_id = e.position_id
      WHERE e.app_user_id = p_user AND e.status <> 'terminated' AND u.structure_id = p_structure AND u.is_active
      ORDER BY u.sort_order NULLS LAST, u.name LIMIT 1),
    (SELECT pl.org_unit_id FROM property.employee e JOIN property.org_placement pl ON pl.employee_id = e.id
       JOIN property.org_unit u ON u.id = pl.org_unit_id
      WHERE e.app_user_id = p_user AND e.status <> 'terminated' AND u.structure_id = p_structure
        AND pl.start_date <= current_date AND (pl.end_date IS NULL OR pl.end_date >= current_date)
      ORDER BY pl.portion DESC NULLS LAST LIMIT 1))
$$;

-- The operational version keeps its name for everything that already calls it.
CREATE OR REPLACE FUNCTION property.user_org_unit(p_user uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT property.user_org_unit_in(p_user, property.operational_structure())
$$;
-- Where an officer sits in the structure Service Requests follows.
CREATE OR REPLACE FUNCTION property.sr_user_unit(p_user uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT property.user_org_unit_in(p_user, property.workflow_structure('service_requests'))
$$;

-- The levels above each unit, for EVERY structure now (it was the operational
-- one only), with the structure it belongs to at the end.
CREATE OR REPLACE VIEW property.v_org_unit_slots AS
WITH RECURSIVE chain AS (
  SELECT u.id AS unit_id, u.id AS anc_id, 0 AS d
    FROM property.org_unit u
  UNION ALL
  SELECT c.unit_id, p.parent_id, c.d + 1
    FROM chain c JOIN property.org_unit p ON p.id = c.anc_id
   WHERE p.parent_id IS NOT NULL AND c.d < 15
)
SELECT c.unit_id AS id,
       min(u0.name) AS name,
       min(u0.kind) AS kind,
       bool_and(u0.is_active) AS is_active,
       COALESCE((array_agg(a.id ORDER BY c.d) FILTER (WHERE a.kind = 'directorate'))[1],
                (array_agg(a.id ORDER BY c.d) FILTER (WHERE a.kind = 'executive'))[1]) AS directorate_id,
       COALESCE((array_agg(a.name ORDER BY c.d) FILTER (WHERE a.kind = 'directorate'))[1],
                (array_agg(a.name ORDER BY c.d) FILTER (WHERE a.kind = 'executive'))[1]) AS directorate,
       (array_agg(a.id ORDER BY c.d) FILTER (WHERE a.kind = 'branch'))[1] AS department_id,
       (array_agg(a.name ORDER BY c.d) FILTER (WHERE a.kind = 'branch'))[1] AS department,
       (array_agg(a.id ORDER BY c.d) FILTER (WHERE a.kind = 'section'))[1] AS section_id,
       (array_agg(a.name ORDER BY c.d) FILTER (WHERE a.kind = 'section'))[1] AS section,
       (array_agg(a.id ORDER BY (a.kind = 'team') DESC, c.d) FILTER (WHERE a.kind IN ('team','unit','subunit','group')))[1] AS team_id,
       (array_agg(a.name ORDER BY (a.kind = 'team') DESC, c.d) FILTER (WHERE a.kind IN ('team','unit','subunit','group')))[1] AS team,
       string_agg(a.name, ' > ' ORDER BY c.d DESC) AS path,
       min(u0.structure_id::text)::uuid AS structure_id
  FROM chain c
  JOIN property.org_unit a ON a.id = c.anc_id
  JOIN property.org_unit u0 ON u0.id = c.unit_id
 GROUP BY c.unit_id;

-- Each request type's unit, in the structure Service Requests follows.
CREATE OR REPLACE FUNCTION property.sr_refresh_structure_units() RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int := 0; m int := 0; st uuid := property.workflow_structure('service_requests');
BEGIN
  UPDATE property.sr_request_type t
     SET structure_unit_id = x.unit
    FROM (SELECT t2.id,
                 COALESCE(property.user_org_unit_in(t2.responsible_officer_user_id, st),
                          (SELECT g.structure_unit_id FROM property.sr_action_group g
                             JOIN property.org_unit u ON u.id = g.structure_unit_id
                            WHERE g.id = t2.action_group_id AND u.structure_id = st)) AS unit
            FROM property.sr_request_type t2) x
   WHERE x.id = t.id AND t.structure_unit_id IS DISTINCT FROM x.unit;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE property.service_request r
     SET structure_unit_id = t.structure_unit_id
    FROM property.sr_request_type t
   WHERE t.id = r.type_id AND r.finalised_date IS NULL AND r.deleted_at IS NULL
     AND r.structure_unit_id IS DISTINCT FROM t.structure_unit_id;
  GET DIAGNOSTICS m = ROW_COUNT;
  RETURN n + m;
END $$;

-- ---- 2. THE STAFF MOBILE VIEW -----------------------------------------------
-- Which modules the staff mobile view offers. A module with no row follows the
-- default for it (the field modules on, the rest off); the staff app's own
-- module switches and each officer's role still decide what anyone sees.
CREATE TABLE IF NOT EXISTS property.staff_mobile_module (
  module_key   text PRIMARY KEY,
  is_enabled   boolean NOT NULL,
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- The structure an approval kind follows (chosen on the kind), else the operational one.
CREATE OR REPLACE FUNCTION property.approval_structure(p_kind text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT k.structure_id FROM property.approval_kind k JOIN property.org_structure s ON s.id = k.structure_id AND s.is_active WHERE k.code = p_kind),
    property.operational_structure())
$$;
