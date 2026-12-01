-- =============================================================================
-- 0497  CHANGES FOR CLAUDE VERSION 5 (build 35, 23 November 2026).
--
--  1. Title formats any council can define, for every state and territory and
--     Norfolk Island: optional parts in a title template, more kinds, and the
--     common national title types ready to switch on.
--  2. Organisation levels named by the council (Branch becomes Department by
--     default), eight levels deep.
--  3. The structure kept by date: the history of every unit and of where every
--     position sits, and restructures planned ahead and applied on their date.
--  4. A Service Requests team can take its members from a unit of any
--     organisation structure.
-- Idempotent. Nothing is deleted.
-- =============================================================================

-- ---- 1. Titles -------------------------------------------------------------------
ALTER TABLE property.title_type ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE property.title_type ADD COLUMN IF NOT EXISTS example text;
ALTER TABLE property.title_type DROP CONSTRAINT IF EXISTS title_type_kind_check;
ALTER TABLE property.title_type ADD CONSTRAINT title_type_kind_check
  CHECK (kind IN ('torrens','strata','company','part_strata','crown','community','leasehold','historic','other'));

/* A template part in square brackets is left out when any field in it is
   empty, so "[Lot: {lot}] [Sec: {section}]" reads "Lot: 144" when there is no
   section, rather than "Lot: 144 Sec:". Templates without brackets behave
   exactly as before. */
CREATE OR REPLACE FUNCTION property.format_title(p_title_type_id uuid, p_fields jsonb)
RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
    v_template text;
    v_out      text;
    v_kv       record;
    v_group    text;
    v_filled   text;
BEGIN
    IF p_title_type_id IS NULL THEN RETURN NULL; END IF;
    SELECT format_template INTO v_template FROM property.title_type WHERE id = p_title_type_id;
    IF v_template IS NULL THEN RETURN NULL; END IF;
    v_out := v_template;
    -- optional groups: keep a group only when every token in it has a value
    LOOP
        v_group := substring(v_out from '\[[^\[\]]*\]');
        EXIT WHEN v_group IS NULL;
        v_filled := substr(v_group, 2, length(v_group) - 2);
        FOR v_kv IN SELECT key, value FROM jsonb_each_text(coalesce(p_fields, '{}'::jsonb)) LOOP
            IF btrim(coalesce(v_kv.value, '')) <> '' THEN
                v_filled := replace(v_filled, '{' || v_kv.key || '}', v_kv.value);
            END IF;
        END LOOP;
        IF v_filled ~ '\{[a-zA-Z0-9_]+\}' THEN v_filled := ''; END IF;
        v_out := replace(v_out, v_group, v_filled);
    END LOOP;
    FOR v_kv IN SELECT key, value FROM jsonb_each_text(coalesce(p_fields, '{}'::jsonb)) LOOP
        v_out := replace(v_out, '{' || v_kv.key || '}', coalesce(v_kv.value, ''));
    END LOOP;
    v_out := regexp_replace(v_out, '\{[a-zA-Z0-9_]+\}', '', 'g');
    v_out := btrim(regexp_replace(v_out, '\s+', ' ', 'g'));
    RETURN nullif(v_out, '');
END;
$$;

/* The national set, ready to switch on. A council's own types are untouched
   (ON CONFLICT DO NOTHING); the NSW historical identifiers start on for councils in
   NSW, and the Lot, Section, Portion and Sheet type for Norfolk Island starts on
   everywhere. Every one can be renamed, re-templated, given more fields
   or switched off under Properties, Title Types. */
DO $$
DECLARE
  t record; tid uuid; f record; ord int; council_state text;
BEGIN
  SELECT upper(COALESCE(jurisdiction,'NSW')) INTO council_state FROM platform.council LIMIT 1;
  council_state := COALESCE(council_state, 'NSW');   -- a new database has no council row yet
  FOR t IN SELECT * FROM (VALUES
    -- code, name, jurisdiction, kind, template, example, fields (code:label:required|...)
    ('AUTO_CONSOL','Auto Consol (several lots on one title)','NSW','historic','Auto Consol {volume}-{folio}','Auto Consol 4567-89','volume:Volume:Y|folio:Folio:Y'),
    ('FOLIO_ID','Folio Identifier (Lot/Plan)','NSW','torrens','{lot}[/{section}]/{plan_type}{plan}','12/DP123456','lot:Lot:Y|section:Section:N|plan_type:Plan type (DP or SP):Y|plan:Plan number:Y'),
    ('VOL_FOLIO','Volume and Folio (historical)','ALL','historic','Vol {volume} Fol {folio}','Vol 10234 Fol 567','volume:Volume:Y|folio:Folio:Y'),
    ('LOT_SEC_POR_SH','Lot, Section, Portion and Sheet','NF','other','[Lot: {lot}] [Sec: {section}] [Por: {portion}] [Sh: {sheet}]','Lot: 144 Sec: 22 Por: 37o9 Sh: 61','lot:Lot:Y|section:Section:N|portion:Portion:N|sheet:Sheet:N'),
    ('VIC_LP','Lot on Lodged Plan','VIC','torrens','Lot {lot} LP{plan}','Lot 5 LP12345','lot:Lot:Y|plan:Lodged Plan number:Y'),
    ('VIC_PS','Lot on Plan of Subdivision','VIC','torrens','Lot {lot} PS{plan}','Lot 5 PS654321','lot:Lot:Y|plan:Plan of Subdivision number:Y'),
    ('VIC_RP','Lot on Registered Plan (Vic)','VIC','torrens','Lot {lot} RP{plan}','Lot 2 RP1234','lot:Lot:Y|plan:Registered Plan number:Y'),
    -- The same definitions as the Victorian state pack (Administration, state pack), so loading the pack switches these on rather than redefining them.
    ('VIC_CP','Lot on Cluster Plan','VIC','strata','Lot {lot} CP{plan}','Lot 1 CP123456','lot:Lot:Y|plan:Cluster Plan number:Y'),
    ('VIC_TP','Lot on Title Plan','VIC','torrens','Lot {lot} TP{plan}','Lot 1 TP123456','lot:Lot:Y|plan:Title Plan number:Y'),
    ('QLD_RP','Lot on Registered Plan (Qld)','QLD','torrens','Lot {lot} RP{plan}','Lot 10 RP876543','lot:Lot:Y|plan:Registered Plan number:Y'),
    ('QLD_SP','Lot on Survey Plan','QLD','torrens','Lot {lot} SP{plan}','Lot 3 SP212345','lot:Lot:Y|plan:Survey Plan number:Y'),
    ('QLD_BUP','Lot on Building Units Plan','QLD','strata','Lot {lot} BUP{plan}','Lot 4 BUP1234','lot:Lot:Y|plan:Building Units Plan number:Y'),
    ('QLD_GTP','Lot on Group Titles Plan','QLD','strata','Lot {lot} GTP{plan}','Lot 7 GTP105','lot:Lot:Y|plan:Group Titles Plan number:Y'),
    ('WA_PLAN','Lot on Plan (WA)','WA','torrens','Lot {lot} on Plan {plan}','Lot 20 on Plan 45678','lot:Lot:Y|plan:Plan number:Y'),
    ('WA_DIAGRAM','Lot on Diagram','WA','torrens','Lot {lot} on Diagram {plan}','Lot 8 on Diagram 1234','lot:Lot:Y|plan:Diagram number:Y'),
    ('WA_STRATA','Lot on Strata Plan (WA)','WA','strata','Lot {lot} on Strata Plan {plan}','Lot 3 on Strata Plan 12345','lot:Lot:Y|plan:Strata Plan number:Y'),
    ('WA_SURVEY_STRATA','Lot on Survey-Strata Plan','WA','strata','Lot {lot} on Survey-Strata Plan {plan}','Lot 9 on Survey-Strata Plan 6789','lot:Lot:Y|plan:Survey-Strata Plan number:Y'),
    ('WA_LOCATION','Location','WA','crown','Location {location}[ {district}]','Location 1234 Avon','location:Location number:Y|district:Land district:N'),
    ('SA_DP','Allotment in Deposited Plan','SA','torrens','Allotment {lot} DP {plan}','Allotment 12 DP 34567','lot:Allotment:Y|plan:Deposited Plan number:Y'),
    ('SA_FP','Allotment in Filed Plan','SA','torrens','Allotment {lot} FP {plan}','Allotment 3 FP 1234','lot:Allotment:Y|plan:Filed Plan number:Y'),
    ('SA_SP','Unit in Strata Plan (SA)','SA','strata','Unit {lot} SP {plan}','Unit 4 SP 1234','lot:Unit:Y|plan:Strata Plan number:Y'),
    ('SA_CP','Lot in Community Plan','SA','community','Lot {lot} CP {plan}','Lot 6 CP 23456','lot:Lot:Y|plan:Community Plan number:Y'),
    ('SA_CT','Certificate of Title (SA)','SA','historic','CT {volume}/{folio}','CT 5432/123','volume:Volume:Y|folio:Folio:Y'),
    ('SA_SECTION_HUNDRED','Section in Hundred','SA','crown','Section {section} Hundred of {hundred}','Section 123 Hundred of Adelaide','section:Section:Y|hundred:Hundred:Y'),
    ('TAS_SP','Lot on Sealed Plan','TAS','torrens','Lot {lot} SP {plan}','Lot 3 SP 123456','lot:Lot:Y|plan:Sealed Plan number:Y'),
    ('TAS_STRATA','Lot on Strata Plan (Tas)','TAS','strata','Lot {lot} Strata Plan {plan}','Lot 2 Strata Plan 1234','lot:Lot:Y|plan:Strata Plan number:Y'),
    ('ACT_BLOCK','Block and Section','ACT','leasehold','Block {block} Section {section} {division}','Block 14 Section 22 Yarralumla','block:Block:Y|section:Section:Y|division:Division or suburb:Y'),
    ('ACT_UP','Unit on Units Plan (ACT)','ACT','strata','Unit {unit} UP {plan}','Unit 5 UP 3456','unit:Unit:Y|plan:Units Plan number:Y'),
    ('NT_LOT','Lot in Town or Hundred','NT','torrens','Lot {lot} {place}','Lot 4567 Town of Darwin','lot:Lot:Y|place:Town or Hundred:Y'),
    ('NT_UP','Unit on Units Plan (NT)','NT','strata','Unit {unit} UP {plan}','Unit 12 UP 98/123','unit:Unit:Y|plan:Units Plan number:Y'),
    ('NT_PORTION','NT Portion','NT','crown','NT Portion {portion}','NT Portion 1234','portion:Portion:Y')
  ) AS v(code, name, jur, kind, tpl, example, fields) LOOP
    INSERT INTO property.title_type (code, name, jurisdiction, format_template, is_active, is_strata, strata_kind, kind, example)
    VALUES (t.code, t.name, t.jur, t.tpl,
            (t.jur = council_state AND t.kind = 'historic') OR (t.code IN ('AUTO_CONSOL','FOLIO_ID','VOL_FOLIO') AND council_state = 'NSW') OR t.jur = 'NF',
            t.kind = 'strata', CASE WHEN t.kind = 'strata' THEN 'S' END, t.kind, t.example)
    ON CONFLICT (code) DO NOTHING RETURNING id INTO tid;
    IF tid IS NOT NULL THEN
      ord := 10;
      FOR f IN SELECT split_part(x, ':', 1) AS code, split_part(x, ':', 2) AS label, split_part(x, ':', 3) = 'Y' AS req
                 FROM unnest(string_to_array(t.fields, '|')) AS x LOOP
        INSERT INTO property.title_type_field (title_type_id, code, label, display_order, is_required, data_type_code, usage)
        VALUES (tid, f.code, f.label, ord, f.req, 'string', 'Y') ON CONFLICT DO NOTHING;
        ord := ord + 10;
      END LOOP;
    END IF;
    tid := NULL;
  END LOOP;
END $$;

-- ---- 2. Organisation levels ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.org_level (
  kind        text PRIMARY KEY,
  level_no    int NOT NULL UNIQUE,
  name        text NOT NULL,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT org_level_no_chk CHECK (level_no BETWEEN 1 AND 8)
);
INSERT INTO property.org_level (kind, level_no, name) VALUES
  ('executive',1,'Executive'), ('directorate',2,'Directorate'), ('branch',3,'Department'), ('section',4,'Section'),
  ('team',5,'Team'), ('unit',6,'Unit'), ('subunit',7,'Sub-unit'), ('group',8,'Group')
ON CONFLICT (kind) DO NOTHING;
ALTER TABLE property.org_unit DROP CONSTRAINT IF EXISTS org_unit_kind_chk;
ALTER TABLE property.org_unit ADD CONSTRAINT org_unit_kind_chk
  CHECK (kind IN ('executive','directorate','branch','section','team','unit','subunit','group'));

-- ---- 3. The structure by date -----------------------------------------------------------
/* Every unit belongs to a structure. A unit written without one (sample data,
   an import, an older screen) joins its parent's structure, or the operational
   one, so it is never missing from every structure's tree. */
CREATE OR REPLACE FUNCTION property.trg_org_unit_structure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.structure_id IS NULL THEN
    IF NEW.parent_id IS NOT NULL THEN
      SELECT structure_id INTO NEW.structure_id FROM property.org_unit WHERE id = NEW.parent_id;
    END IF;
    IF NEW.structure_id IS NULL THEN
      SELECT id INTO NEW.structure_id FROM property.org_structure WHERE is_operational LIMIT 1;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_org_unit_structure ON property.org_unit;
CREATE TRIGGER trg_org_unit_structure BEFORE INSERT OR UPDATE OF structure_id ON property.org_unit
  FOR EACH ROW EXECUTE FUNCTION property.trg_org_unit_structure();
UPDATE property.org_unit SET structure_id = (SELECT id FROM property.org_structure WHERE is_operational LIMIT 1)
 WHERE structure_id IS NULL AND EXISTS (SELECT 1 FROM property.org_structure WHERE is_operational);

CREATE TABLE IF NOT EXISTS property.org_restructure (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           text NOT NULL,
  structure_id   uuid REFERENCES property.org_structure(id) ON DELETE CASCADE,
  effective_date date NOT NULL,
  status         text NOT NULL DEFAULT 'draft',
  notes          text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  scheduled_by   uuid,
  scheduled_at   timestamptz,
  applied_by     uuid,
  applied_at     timestamptz,
  apply_error    text,
  CONSTRAINT org_restructure_status_chk CHECK (status IN ('draft','scheduled','applied','cancelled'))
);
CREATE TABLE IF NOT EXISTS property.org_restructure_change (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restructure_id  uuid NOT NULL REFERENCES property.org_restructure(id) ON DELETE CASCADE,
  seq             int NOT NULL DEFAULT 0,
  action          text NOT NULL,
  unit_id         uuid REFERENCES property.org_unit(id) ON DELETE CASCADE,
  temp_key        text,
  parent_unit_id  uuid REFERENCES property.org_unit(id) ON DELETE SET NULL,
  parent_temp_key text,
  name            text,
  kind            text,
  cost_centre     text,
  position_id     uuid REFERENCES property.position(id) ON DELETE CASCADE,
  note            text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT org_restructure_change_action_chk CHECK (action IN ('add','rename','move','relevel','retire','move_position'))
);
CREATE INDEX IF NOT EXISTS idx_org_restructure_change ON property.org_restructure_change (restructure_id, seq);

CREATE TABLE IF NOT EXISTS property.org_unit_history (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  unit_id        uuid NOT NULL,
  structure_id   uuid,
  name           text NOT NULL,
  kind           text NOT NULL,
  parent_id      uuid,
  cost_centre    text,
  is_active      boolean NOT NULL,
  valid_from     timestamptz NOT NULL,
  valid_to       timestamptz,
  restructure_id uuid,
  changed_by     uuid
);
CREATE INDEX IF NOT EXISTS idx_org_unit_history ON property.org_unit_history (unit_id, valid_from);
CREATE TABLE IF NOT EXISTS property.position_unit_history (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  position_id    uuid NOT NULL,
  org_unit_id    uuid,
  title          text,
  is_active      boolean NOT NULL,
  valid_from     timestamptz NOT NULL,
  valid_to       timestamptz,
  restructure_id uuid,
  changed_by     uuid
);
CREATE INDEX IF NOT EXISTS idx_position_unit_history ON property.position_unit_history (position_id, valid_from);

/* When a change happens. A restructure being applied sets app.org_effective to
   its effective date (and app.org_restructure to its id), so the history says
   the new shape began on the day the council chose, not on the day somebody
   pressed the button. */
CREATE OR REPLACE FUNCTION property.org_effective_at() RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$
DECLARE v text;
BEGIN
  BEGIN v := current_setting('app.org_effective', true); EXCEPTION WHEN others THEN v := NULL; END;
  IF v IS NULL OR v = '' THEN RETURN now(); END IF;
  RETURN (v::date)::timestamptz;
END $$;
CREATE OR REPLACE FUNCTION property.org_restructure_now() RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE v text;
BEGIN
  BEGIN v := current_setting('app.org_restructure', true); EXCEPTION WHEN others THEN v := NULL; END;
  RETURN nullif(v, '')::uuid;
END $$;
CREATE OR REPLACE FUNCTION property.org_actor() RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE v text;
BEGIN
  BEGIN v := current_setting('app.current_user_id', true); EXCEPTION WHEN others THEN v := NULL; END;
  RETURN nullif(v, '')::uuid;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION property.trg_org_unit_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE at timestamptz := property.org_effective_at();
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.name IS NOT DISTINCT FROM NEW.name AND OLD.kind IS NOT DISTINCT FROM NEW.kind
     AND OLD.parent_id IS NOT DISTINCT FROM NEW.parent_id AND OLD.cost_centre IS NOT DISTINCT FROM NEW.cost_centre
     AND OLD.is_active IS NOT DISTINCT FROM NEW.is_active AND OLD.structure_id IS NOT DISTINCT FROM NEW.structure_id THEN
    RETURN NEW;
  END IF;
  IF TG_OP IN ('UPDATE','DELETE') THEN
    UPDATE property.org_unit_history SET valid_to = GREATEST(at, valid_from) WHERE unit_id = OLD.id AND valid_to IS NULL;
  END IF;
  IF TG_OP IN ('INSERT','UPDATE') THEN
    INSERT INTO property.org_unit_history (unit_id, structure_id, name, kind, parent_id, cost_centre, is_active, valid_from, restructure_id, changed_by)
    VALUES (NEW.id, NEW.structure_id, NEW.name, NEW.kind, NEW.parent_id, NEW.cost_centre, NEW.is_active, at, property.org_restructure_now(), property.org_actor());
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS trg_org_unit_history ON property.org_unit;
CREATE TRIGGER trg_org_unit_history AFTER INSERT OR UPDATE OR DELETE ON property.org_unit
  FOR EACH ROW EXECUTE FUNCTION property.trg_org_unit_history();

CREATE OR REPLACE FUNCTION property.trg_position_unit_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE at timestamptz := property.org_effective_at();
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.org_unit_id IS NOT DISTINCT FROM NEW.org_unit_id AND OLD.title IS NOT DISTINCT FROM NEW.title
     AND OLD.is_active IS NOT DISTINCT FROM NEW.is_active THEN
    RETURN NEW;
  END IF;
  IF TG_OP IN ('UPDATE','DELETE') THEN
    UPDATE property.position_unit_history SET valid_to = GREATEST(at, valid_from) WHERE position_id = OLD.id AND valid_to IS NULL;
  END IF;
  IF TG_OP IN ('INSERT','UPDATE') THEN
    INSERT INTO property.position_unit_history (position_id, org_unit_id, title, is_active, valid_from, restructure_id, changed_by)
    VALUES (NEW.id, NEW.org_unit_id, NEW.title, NEW.is_active, at, property.org_restructure_now(), property.org_actor());
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS trg_position_unit_history ON property.position;
CREATE TRIGGER trg_position_unit_history AFTER INSERT OR UPDATE OR DELETE ON property.position
  FOR EACH ROW EXECUTE FUNCTION property.trg_position_unit_history();

-- Every unit and position that exists today starts its history on the day it was created.
INSERT INTO property.org_unit_history (unit_id, structure_id, name, kind, parent_id, cost_centre, is_active, valid_from)
SELECT u.id, u.structure_id, u.name, u.kind, u.parent_id, u.cost_centre, u.is_active, COALESCE(u.created_at, now())
  FROM property.org_unit u WHERE NOT EXISTS (SELECT 1 FROM property.org_unit_history h WHERE h.unit_id = u.id);
INSERT INTO property.position_unit_history (position_id, org_unit_id, title, is_active, valid_from)
SELECT p.id, p.org_unit_id, p.title, p.is_active, COALESCE(p.created_at, now())
  FROM property.position p WHERE NOT EXISTS (SELECT 1 FROM property.position_unit_history h WHERE h.position_id = p.id);

-- ---- 4. A team from a unit of any structure ------------------------------------------------
ALTER TABLE property.sr_action_group
  ADD COLUMN IF NOT EXISTS structure_unit_id uuid REFERENCES property.org_unit(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS structure_sub_units boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS structure_synced_at timestamptz;
ALTER TABLE property.sr_action_group_member ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual';
ALTER TABLE property.sr_action_group_member DROP CONSTRAINT IF EXISTS sr_action_group_member_source_chk;
ALTER TABLE property.sr_action_group_member ADD CONSTRAINT sr_action_group_member_source_chk CHECK (source IN ('manual','structure'));

-- ---- Audit -------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['property.org_level','property.org_restructure','property.org_restructure_change'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%2$s ON %1$s', t, split_part(t, '.', 2));
    EXECUTE format('CREATE TRIGGER trg_audit_%2$s AFTER INSERT OR UPDATE OR DELETE ON %1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t, split_part(t, '.', 2));
  END LOOP;
END $$;
