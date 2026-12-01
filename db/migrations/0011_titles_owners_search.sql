-- =============================================================================
-- 0011_titles_owners_search.sql
-- Configurable numbered title types; company + part-strata subdivision support;
-- editable parcels; concatenated owners display; searchable formatted title.
-- Schema + triggers here are safe on fresh and existing DBs. Seed-data equivalents
-- for fresh installs live in the seed files; the INSERT/UPDATEs here upgrade an
-- existing council database.
-- =============================================================================

-- ---- Title types: numbered + kind ------------------------------------------
ALTER TABLE property.title_type
    ADD COLUMN IF NOT EXISTS type_number integer,
    ADD COLUMN IF NOT EXISTS kind text CHECK (kind IN ('torrens','strata','company','part_strata','crown','other'));

UPDATE property.title_type SET type_number=1, kind='torrens' WHERE code='DP'  AND kind IS NULL;
UPDATE property.title_type SET type_number=2, kind='strata'  WHERE code='SP'  AND kind IS NULL;
UPDATE property.title_type SET type_number=9, kind='crown'   WHERE code='CROWN' AND kind IS NULL;

INSERT INTO property.title_type (code, name, jurisdiction, format_template, is_strata, strata_kind, type_number, kind) VALUES
    ('COMPANY',     'Company Title',            'NSW', 'Lot {lot} CT {plan}', true, 'C', 3, 'company'),
    ('PART_STRATA', 'Part-Strata (Strata on Strata)', 'NSW', 'Lot {lot} SP {plan}', true, 'S', 4, 'part_strata')
ON CONFLICT (code) DO NOTHING;

-- ---- Transaction: ownership basis + parent scheme (for part-strata) --------
ALTER TABLE property.parcel_transaction
    ADD COLUMN IF NOT EXISTS ownership_basis text CHECK (ownership_basis IN ('unit_entitlement','company_share')),
    ADD COLUMN IF NOT EXISTS parent_transaction_id uuid REFERENCES property.parcel_transaction(id);

-- Broaden the transaction type check to include company + part-strata.
ALTER TABLE property.parcel_transaction DROP CONSTRAINT IF EXISTS parcel_transaction_type_check;
ALTER TABLE property.parcel_transaction ADD CONSTRAINT parcel_transaction_type_check
    CHECK (type IN ('subdivision_torrens','subdivision_strata','subdivision_company','subdivision_part_strata','consolidation'));

-- ---- Denormalised display columns on property ------------------------------
ALTER TABLE property.property
    ADD COLUMN IF NOT EXISTS owners_display text,
    ADD COLUMN IF NOT EXISTS title_display  text;

CREATE OR REPLACE FUNCTION property.refresh_owners(p_property_id uuid)
RETURNS void LANGUAGE sql AS $$
  UPDATE property.property SET owners_display = (
      SELECT string_agg(c.full_name, ' & ' ORDER BY c.full_name)
        FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id
       WHERE r.property_id = p_property_id AND r.is_current AND r.role = 'owner')
   WHERE id = p_property_id;
$$;

CREATE OR REPLACE FUNCTION property.refresh_title(p_property_id uuid)
RETURNS void LANGUAGE sql AS $$
  UPDATE property.property SET title_display = (
      SELECT string_agg(pa.formatted_title, ', ' ORDER BY pa.formatted_title)
        FROM property.property_parcel pp JOIN property.parcel pa ON pa.id=pp.parcel_id
       WHERE pp.property_id = p_property_id AND pa.status='active')
   WHERE id = p_property_id;
$$;

CREATE OR REPLACE FUNCTION property.trg_role_refresh() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM property.refresh_owners(COALESCE(NEW.property_id, OLD.property_id));
  RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS trg_role_owners ON property.property_role;
CREATE TRIGGER trg_role_owners AFTER INSERT OR UPDATE OR DELETE ON property.property_role
  FOR EACH ROW EXECUTE FUNCTION property.trg_role_refresh();

CREATE OR REPLACE FUNCTION property.trg_link_refresh() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM property.refresh_title(COALESCE(NEW.property_id, OLD.property_id));
  RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS trg_link_title ON property.property_parcel;
CREATE TRIGGER trg_link_title AFTER INSERT OR DELETE ON property.property_parcel
  FOR EACH ROW EXECUTE FUNCTION property.trg_link_refresh();

CREATE OR REPLACE FUNCTION property.trg_parcel_title_refresh() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid uuid;
BEGIN
  FOR pid IN SELECT property_id FROM property.property_parcel WHERE parcel_id = NEW.id LOOP
    PERFORM property.refresh_title(pid);
  END LOOP;
  RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS trg_parcel_title ON property.parcel;
CREATE TRIGGER trg_parcel_title AFTER UPDATE OF formatted_title, status ON property.parcel
  FOR EACH ROW EXECUTE FUNCTION property.trg_parcel_title_refresh();

-- Backfill existing rows.
SELECT property.refresh_owners(id) FROM property.property;
SELECT property.refresh_title(id)  FROM property.property;

-- ---- Grid columns + field defs for existing DBs (fresh gets them from seed) --
INSERT INTO meta.field_definition (entity_id, code, data_type_code, storage_kind, storage_column, is_custom, is_system, form_label, query_label, field_group, is_readonly, display_order, empty_text)
SELECT e.id, 'title_display', 'string', 'column', 'title_display', false, true, 'Title', 'Title (Lot/Plan)', 'Title', true, 15, '—'
FROM meta.entity_definition e WHERE e.code='property' ON CONFLICT (entity_id, code) DO NOTHING;

INSERT INTO meta.field_definition (entity_id, code, data_type_code, storage_kind, storage_column, is_custom, is_system, form_label, query_label, field_group, is_readonly, display_order, empty_text)
SELECT e.id, 'owners_display', 'string', 'column', 'owners_display', false, true, 'Owners', 'Owners', 'Ownership', true, 25, 'No current owner'
FROM meta.entity_definition e WHERE e.code='property' ON CONFLICT (entity_id, code) DO NOTHING;

INSERT INTO meta.grid_column (grid_view_id, field_id, display_order, is_filterable, is_sortable, filter_operator)
SELECT gv.id, fd.id, c.ord, true, true, 'contains'
FROM meta.grid_view gv
JOIN meta.entity_definition e ON e.id=gv.entity_id AND e.code='property'
JOIN (VALUES ('title_display',15),('owners_display',55)) AS c(code,ord) ON true
JOIN meta.field_definition fd ON fd.entity_id=e.id AND fd.code=c.code
WHERE gv.code='ALL_PROPERTIES' ON CONFLICT (grid_view_id, field_id) DO NOTHING;
