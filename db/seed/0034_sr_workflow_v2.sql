-- =============================================================================
-- 0034_sr_workflow_v2.sql  —  demo data for the richer workflow + AI intake.
--
-- Fills in the guidance rich-text + icons on the request catalogue, sets the
-- Division/Section routing, gives the standard workflow a real transition graph
-- (forward, skip-to-finalise, and step-back) plus per-stage checklists, and makes
-- sure the AI config singleton exists (disabled — the built-in matcher just runs).
-- Idempotent.
-- =============================================================================

-- --- Division / Section on every request type --------------------------------
-- Division = the division that owns the type's department; Section defaults to
-- the department itself (councils often run Division › Department › Section).
UPDATE property.sr_request_type t
   SET division_id = div.id,
       section_id  = COALESCE(t.section_id, dep.id)
  FROM property.sr_org_unit dep
  LEFT JOIN property.sr_org_unit div ON div.id = dep.parent_id
 WHERE t.org_unit_id = dep.id
   AND t.division_id IS NULL;

-- --- Icons on the catalogue (emoji glyphs; purely presentational) -------------
UPDATE property.sr_request_type SET icon = v.icon FROM (VALUES
  ('ABANDONED_VEH','🚗'),('ILLEGAL_PARK','🅿️'),('DOG_BARKING','🐕'),('DOG_ATTACK','⚠️'),
  ('STRAY_ANIMAL','🐾'),('BEES_COUNCIL','🐝'),('AIR_POLL_COM','🏭'),('AIR_POLL_RES','💨'),
  ('ASBESTOS','☣️'),('NOISE_COM','🔊'),('NOISE_RES','🔊'),('NOXIOUS_WEEDS','🌿'),
  ('WATER_POLL','💧'),('STORMWATER','🌧️'),('POTHOLE','🕳️'),('FOOTPATH','🚶'),
  ('BUS_SHELTER','🚌'),('CARPARK_MAINT','🅿️'),('BIKEWAY','🚲'),('ILLEGAL_BUILD','🏗️'),
  ('ILLEGAL_USE','🏢'),('BIN_NEW','🗑️'),('BIN_REPAIR','🗑️'),('MISSED_BIN','♻️'),
  ('ILLEGAL_DUMP','🚯'),('TREE_MAINT','🌳'),('TREE_ILLEGAL','🪓'),('PARK_MAINT','🏞️'),
  ('GRAFFITI','🎨'),('GENERAL_ENQ','💬')
) AS v(code, icon) WHERE sr_request_type.code = v.code AND (sr_request_type.icon IS NULL OR sr_request_type.icon = '');

-- --- Full guidance for the worked example (Abandoned Vehicles, per the CRM) ---
UPDATE property.sr_request_type SET
  overview = COALESCE(overview, 'Raise Service Request. Council can take action to have an abandoned vehicle removed. Council will attempt to contact the owner if known and may impound the vehicle after due process.'),
  information_required = COALESCE(information_required, '1. Where is the vehicle?
2. Registration number, make, model, colour?
3. How long has the vehicle been there?'),
  action_by_council = COALESCE(action_by_council, 'Council will:
- Investigate the matter.
- Commence action with a view to impounding the vehicle.
- Issue penalty notices as appropriate.
- Update the complainant.'),
  immediate_action = COALESCE(immediate_action, 'If the vehicle is in a clearway zone report the matter immediately and issue a penalty notice.'),
  customer_instructions = COALESCE(customer_instructions, 'A Ranger will investigate this abandoned vehicle within 72 hours and keep you informed of the outcome.')
 WHERE code = 'ABANDONED_VEH';

-- Light-touch guidance for a few more so the AI intake + detail views show
-- meaningful content out of the box.
UPDATE property.sr_request_type SET
  overview = COALESCE(overview, 'Raise a service request. Council will inspect and arrange the appropriate works or action.'),
  information_required = COALESCE(information_required, '1. Exact location (address, street or park)?
2. Description of the problem?
3. Is it an immediate safety hazard?'),
  customer_instructions = COALESCE(customer_instructions, 'Council will assess your request against its service standards and keep you updated on progress.')
 WHERE code IN ('POTHOLE','FOOTPATH','ILLEGAL_DUMP','TREE_MAINT','PARK_MAINT','GRAFFITI','MISSED_BIN','DOG_ATTACK','WATER_POLL','NOISE_RES')
   AND overview IS NULL;

-- --- Standard workflow: a real transition graph ------------------------------
-- Forward 1→2→3→4, allow finalising early from any open stage, and allow a
-- step back to the previous stage (e.g. re-open an investigation).
INSERT INTO property.sr_workflow_transition (workflow_id, from_seq, to_seq)
SELECT w.id, v.f, v.t FROM (VALUES
  (1,2),(2,3),(3,4),        -- forward
  (1,4),(2,4),              -- skip straight to finalised
  (2,1),(3,2)               -- step back
) AS v(f, t)
JOIN property.sr_workflow w ON w.code = 'standard'
ON CONFLICT (workflow_id, from_seq, to_seq) DO NOTHING;

-- --- Per-stage checklists on the standard workflow ---------------------------
INSERT INTO property.sr_workflow_step_action (step_id, seq, label, is_required)
SELECT ws.id, v.seq, v.label, v.req FROM (VALUES
  (2, 1, 'Inspect / photograph the site', true),
  (2, 2, 'Confirm reporter contact details', false),
  (3, 1, 'Schedule the works or action', true),
  (3, 2, 'Notify the customer that action is underway', false)
) AS v(step_seq, seq, label, req)
JOIN property.sr_workflow w ON w.code = 'standard'
JOIN property.sr_workflow_step ws ON ws.workflow_id = w.id AND ws.seq = v.step_seq
WHERE NOT EXISTS (
  SELECT 1 FROM property.sr_workflow_step_action a WHERE a.step_id = ws.id AND a.label = v.label
);

-- --- Publicly available request types (for the customer / mobile app) --------
-- The common front-counter requests residents lodge themselves; the rest stay
-- internal-only until a council opts them in.
UPDATE property.sr_request_type
   SET is_public = true
 WHERE code IN ('ABANDONED_VEH','ILLEGAL_PARK','DOG_BARKING','STRAY_ANIMAL','NOISE_RES',
                'POTHOLE','FOOTPATH','MISSED_BIN','BIN_REPAIR','ILLEGAL_DUMP',
                'TREE_MAINT','PARK_MAINT','GRAFFITI','GENERAL_ENQ');

-- --- AI config singleton (built-in matcher; LLM off until configured) --------
INSERT INTO property.sr_ai_config (id, enabled, provider) VALUES (1, false, 'builtin')
ON CONFLICT (id) DO NOTHING;
