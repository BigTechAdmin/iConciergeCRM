-- =============================================================================
-- 0510  The Org Structure everywhere (build 48): Changes for Claude version 12.
--
--   Service Requests stop using their own Division, Department, Section and
--   Team (sr_org_unit) and use the Org Structure set up in People & Payroll
--   (the operational structure: org_unit, position, org_level).
--
--   * A request type has an Org Structure unit: the unit its Responsible
--     Officer's position sits in (or the unit of its action group when no
--     officer is named). Its Directorate, Department, Section and Team are that
--     unit and the units above it, named by the levels People & Payroll uses.
--   * A request carries the unit of its type, filled in by a trigger on every
--     insert and every change of type, so no lodging path can miss it.
--   * A request with no officer after routing goes to the type's Responsible
--     Officer, so the Officer column says who has it.
--   * Escalation rules can be limited to an Org Structure unit, and breaches and
--     escalations go up the structure (the officer's manager, the unit's
--     manager, then the next manager up).
--   * Requisitions carry the Org Structure unit they are raised for; purchase
--     orders can go through Approvals, routed up the structure by purchase
--     limit, like requisitions; and both are switched on.
--
-- Add-only. The old sr_org_unit rows and columns stay, unread by Service
-- Requests, so nothing a council recorded is lost.
-- =============================================================================

ALTER TABLE property.sr_request_type ADD COLUMN IF NOT EXISTS structure_unit_id uuid REFERENCES property.org_unit(id) ON DELETE SET NULL;
ALTER TABLE property.service_request ADD COLUMN IF NOT EXISTS structure_unit_id uuid REFERENCES property.org_unit(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS ix_service_request_structure_unit ON property.service_request(structure_unit_id);
ALTER TABLE property.sr_sla_escalation_rule ADD COLUMN IF NOT EXISTS structure_unit_id uuid REFERENCES property.org_unit(id) ON DELETE SET NULL;
ALTER TABLE property.sr_sla_escalation_rule ADD COLUMN IF NOT EXISTS follow_structure boolean NOT NULL DEFAULT true;
ALTER TABLE property.purchase_requisition ADD COLUMN IF NOT EXISTS org_unit_id uuid REFERENCES property.org_unit(id) ON DELETE SET NULL;
ALTER TABLE property.purchase_order ADD COLUMN IF NOT EXISTS approval_id uuid REFERENCES property.approval_request(id) ON DELETE SET NULL;
ALTER TABLE property.procurement_settings ADD COLUMN IF NOT EXISTS po_approval boolean NOT NULL DEFAULT true;

-- ---- THE OPERATIONAL STRUCTURE ----------------------------------------------
CREATE OR REPLACE FUNCTION property.operational_structure() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM property.org_structure WHERE is_operational AND is_active ORDER BY created_at LIMIT 1
$$;

-- Where a signed in officer sits in the Org Structure: the unit of their
-- position, or else the unit they are placed in, in the operational structure.
CREATE OR REPLACE FUNCTION property.user_org_unit(p_user uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT p.org_unit_id FROM property.employee e JOIN property.position p ON p.id = e.position_id
       JOIN property.org_unit u ON u.id = p.org_unit_id
      WHERE e.app_user_id = p_user AND e.status <> 'terminated' AND u.structure_id = property.operational_structure()
      ORDER BY e.start_date DESC NULLS LAST LIMIT 1),
    (SELECT pl.org_unit_id FROM property.employee e JOIN property.org_placement pl ON pl.employee_id = e.id
       JOIN property.org_unit u ON u.id = pl.org_unit_id
      WHERE e.app_user_id = p_user AND e.status <> 'terminated' AND u.structure_id = property.operational_structure()
        AND pl.start_date <= current_date AND (pl.end_date IS NULL OR pl.end_date >= current_date)
      ORDER BY pl.portion DESC NULLS LAST LIMIT 1))
$$;

-- Each unit of the operational structure with the units above it, one slot per
-- level: Directorate (the executive when there is no directorate), Department,
-- Section and Team (a team, or the unit below it). What each level is called is
-- in org_level, which People & Payroll lets the council rename.
CREATE OR REPLACE VIEW property.v_org_unit_slots AS
WITH RECURSIVE chain AS (
  SELECT u.id AS unit_id, u.id AS anc_id, 0 AS d
    FROM property.org_unit u
   WHERE u.structure_id = property.operational_structure()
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
       string_agg(a.name, ' > ' ORDER BY c.d DESC) AS path
  FROM chain c
  JOIN property.org_unit a ON a.id = c.anc_id
  JOIN property.org_unit u0 ON u0.id = c.unit_id
 GROUP BY c.unit_id;

-- The position that manages a unit: its own manager, or the nearest above it.
CREATE OR REPLACE FUNCTION property.unit_manager_position(p_unit uuid) RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE u uuid := p_unit; m uuid; guard int := 0;
BEGIN
  WHILE u IS NOT NULL AND guard < 20 LOOP
    guard := guard + 1;
    SELECT manager_position_id, parent_id INTO m, u FROM property.org_unit WHERE id = u;
    IF m IS NOT NULL THEN RETURN m; END IF;
  END LOOP;
  RETURN NULL;
END $$;

-- The email of whoever holds a position now (their sign-in's email, or their staff email).
CREATE OR REPLACE FUNCTION property.position_holder_email(p_position uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(NULLIF(a.email, ''), NULLIF(e.email, ''))
    FROM property.employee e LEFT JOIN platform.app_user a ON a.id = e.app_user_id
   WHERE e.position_id = p_position AND e.status <> 'terminated'
   ORDER BY e.start_date DESC NULLS LAST LIMIT 1
$$;

-- ---- A REQUEST TAKES ITS TYPE'S UNIT ------------------------------------------
CREATE OR REPLACE FUNCTION property.sr_structure_unit_tg() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.structure_unit_id IS NULL AND NEW.type_id IS NOT NULL THEN
      NEW.structure_unit_id := (SELECT structure_unit_id FROM property.sr_request_type WHERE id = NEW.type_id);
    END IF;
  ELSIF NEW.type_id IS DISTINCT FROM OLD.type_id THEN
    NEW.structure_unit_id := (SELECT structure_unit_id FROM property.sr_request_type WHERE id = NEW.type_id);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_sr_structure_unit ON property.service_request;
CREATE TRIGGER trg_sr_structure_unit BEFORE INSERT OR UPDATE OF type_id ON property.service_request
  FOR EACH ROW EXECUTE FUNCTION property.sr_structure_unit_tg();

-- Each type's unit from its Responsible Officer (or its action group), and the
-- open requests of a type whose unit moved follow it. Run on save, on the
-- maintenance tick (so a restructure or a new position is followed), and now.
CREATE OR REPLACE FUNCTION property.sr_refresh_structure_units() RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int := 0; m int := 0;
BEGIN
  UPDATE property.sr_request_type t
     SET structure_unit_id = x.unit
    FROM (SELECT t2.id,
                 COALESCE(property.user_org_unit(t2.responsible_officer_user_id),
                          (SELECT g.structure_unit_id FROM property.sr_action_group g
                             JOIN property.org_unit u ON u.id = g.structure_unit_id
                            WHERE g.id = t2.action_group_id AND u.structure_id = property.operational_structure())) AS unit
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

SELECT property.sr_refresh_structure_units();
-- Finalised requests had no Org Structure unit before; give them their type's too.
UPDATE property.service_request r SET structure_unit_id = t.structure_unit_id
  FROM property.sr_request_type t
 WHERE t.id = r.type_id AND r.structure_unit_id IS NULL AND t.structure_unit_id IS NOT NULL;

-- ---- AN OPEN REQUEST WITH NO OFFICER GOES TO THE RESPONSIBLE OFFICER -----------
INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by, kind, detail)
SELECT r.id, r.status_id, r.status_id,
       'Allocated to ' || u.display_name || ', the Responsible Officer for ' || t.name || ', because no officer had it.',
       NULL, 'assign', jsonb_build_object('method', 'responsible_officer', 'userId', u.id)
  FROM property.service_request r
  JOIN property.sr_request_type t ON t.id = r.type_id
  JOIN platform.app_user u ON u.id = t.responsible_officer_user_id AND u.is_active
 WHERE r.officer_user_id IS NULL AND r.finalised_date IS NULL AND r.deleted_at IS NULL AND r.is_draft = false;
UPDATE property.service_request r
   SET officer_user_id = u.id, officer_name = u.display_name, officer_email = u.email, assigned_by_method = 'responsible_officer'
  FROM property.sr_request_type t JOIN platform.app_user u ON u.id = t.responsible_officer_user_id AND u.is_active
 WHERE t.id = r.type_id AND r.officer_user_id IS NULL AND r.finalised_date IS NULL AND r.deleted_at IS NULL AND r.is_draft = false;

-- ---- ESCALATION RULES ------------------------------------------------------------
-- A rule limited to an old Service Requests unit takes the Org Structure unit
-- that unit was linked to. One that was linked to nothing is switched off until
-- its unit is chosen again, rather than quietly widening to every request.
UPDATE property.sr_sla_escalation_rule r SET structure_unit_id = s.org_unit_id
  FROM property.sr_org_unit s WHERE s.id = r.org_unit_id AND r.structure_unit_id IS NULL AND s.org_unit_id IS NOT NULL;
UPDATE property.sr_sla_escalation_rule SET is_active = false
 WHERE org_unit_id IS NOT NULL AND structure_unit_id IS NULL AND is_active;

-- ---- PROCUREMENT ---------------------------------------------------------------
-- A requisition's unit is where the person who raised it sits.
UPDATE property.purchase_requisition q SET org_unit_id = property.user_org_unit(COALESCE(q.requested_by, q.created_by))
 WHERE q.org_unit_id IS NULL AND COALESCE(q.requested_by, q.created_by) IS NOT NULL;
-- Requisitions go through Approvals, up the Org Structure.
UPDATE property.procurement_settings SET requisition_approval = true WHERE requisition_approval = false;

-- ---- REPORTING -------------------------------------------------------------------
INSERT INTO reporting.catalogue (view_name, source, description, columns) VALUES
  ('org_structure_unit', 'property.v_org_unit_slots',
   'Org Structure units (People & Payroll) with the directorate, department, section and team above each. service_request.structure_unit_id and sr_request_type.structure_unit_id point here.',
   ARRAY['id','name','kind','is_active','directorate_id','directorate','department_id','department','section_id','section','team_id','team','path'])
ON CONFLICT (view_name) DO UPDATE SET source = EXCLUDED.source, description = EXCLUDED.description, columns = EXCLUDED.columns;
UPDATE reporting.catalogue SET columns = array_append(columns, 'structure_unit_id')
 WHERE view_name = 'sr_request_type' AND columns IS NOT NULL AND NOT ('structure_unit_id' = ANY(columns));
UPDATE reporting.catalogue SET columns = array_append(columns, 'responsible_officer_user_id')
 WHERE view_name = 'sr_request_type' AND columns IS NOT NULL AND NOT ('responsible_officer_user_id' = ANY(columns));
UPDATE reporting.catalogue SET columns = array_append(columns, 'structure_unit_id')
 WHERE view_name = 'service_request' AND columns IS NOT NULL AND NOT ('structure_unit_id' = ANY(columns));
SELECT * FROM reporting.rebuild_views();
