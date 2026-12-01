-- =============================================================================
-- 0003_property_core.sql
-- Core property module: parcel-centric model (per Civica Authority), embedded
-- street register, configurable title types, addresses, improvements,
-- attributes/messages, and per-record custom_data JSONB bags that hold every
-- admin-created custom field described in meta.field_definition.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- STREET REGISTER (embedded)
-- ---------------------------------------------------------------------------
CREATE TABLE property.street_type (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code          citext NOT NULL UNIQUE,     -- 'ST','RD','AVE'
    name          text NOT NULL,              -- 'Street','Road','Avenue'
    abbreviation  text NOT NULL,              -- 'St','Rd','Ave'
    is_active     boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE property.suburb (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name          text   NOT NULL,
    postcode      text   NOT NULL,
    state         text   NOT NULL DEFAULT 'NSW',
    is_active     boolean NOT NULL DEFAULT true,
    custom_data   jsonb  NOT NULL DEFAULT '{}'::jsonb,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (name, postcode, state)
);

CREATE TABLE property.street (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name           text NOT NULL,                 -- 'Beardy' (name only; type held separately)
    street_type_id uuid REFERENCES property.street_type(id),
    suburb_id      uuid NOT NULL REFERENCES property.suburb(id),
    is_active      boolean NOT NULL DEFAULT true,
    custom_data    jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (name, street_type_id, suburb_id)
);
CREATE INDEX idx_street_suburb ON property.street (suburb_id);
CREATE INDEX idx_street_name_trgm ON property.street USING gin (name gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- ADDRESS COMPONENTS (level & unit types)
-- ---------------------------------------------------------------------------
CREATE TABLE property.level_type (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code         citext NOT NULL UNIQUE,     -- 'L','B','G'
    name         text NOT NULL,              -- 'Level','Basement','Ground'
    abbreviation text NOT NULL,
    is_active    boolean NOT NULL DEFAULT true
);

CREATE TABLE property.unit_type (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code         citext NOT NULL UNIQUE,     -- 'U','SHOP','SE'
    name         text NOT NULL,              -- 'Unit','Shop','Suite'
    abbreviation text NOT NULL,
    is_active    boolean NOT NULL DEFAULT true
);

-- ---------------------------------------------------------------------------
-- TITLE TYPES (configurable legal-description structure)
-- Authority "Define Title Types": each title type defines the meaning, label
-- and requiredness of its component fields (Lot / Section / Block / Plan ...).
-- Modelled flexibly (N fields) rather than a fixed 5 so it stays futureproof
-- and works across NSW and other states/territories.
-- ---------------------------------------------------------------------------
CREATE TABLE property.title_type (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code          citext NOT NULL UNIQUE,     -- 'DP','SP','CROWN','OTHER'
    name          text NOT NULL,             -- 'Deposited Plan','Strata Plan'
    jurisdiction  text NOT NULL DEFAULT 'NSW',
    -- template used to build the formatted title from the component values,
    -- referencing field codes, e.g. 'Lot {lot} {section_part} DP {plan}'
    format_template text,
    is_active     boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE property.title_type_field (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title_type_id uuid NOT NULL REFERENCES property.title_type(id) ON DELETE CASCADE,
    code          citext NOT NULL,           -- 'lot','section','block','plan'
    label         text NOT NULL,             -- 'Lot Number'
    display_order integer NOT NULL DEFAULT 0,
    is_required   boolean NOT NULL DEFAULT false,
    data_type_code citext NOT NULL DEFAULT 'string' REFERENCES meta.data_type(code),
    UNIQUE (title_type_id, code)
);

-- ---------------------------------------------------------------------------
-- PARCEL (the core object; every parcel has a unique parcel number)
-- ---------------------------------------------------------------------------
CREATE TABLE property.parcel (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    parcel_number     text NOT NULL UNIQUE,         -- system-assigned unique key (auto-increment)
    parcel_type_id    uuid REFERENCES meta.lookup_value(id),   -- lookup PARCEL_TYPE (Freehold/Strata/Crown/Road)
    parcel_indicator_id uuid REFERENCES meta.lookup_value(id), -- lookup PARCEL_INDICATOR

    title_type_id     uuid REFERENCES property.title_type(id),
    -- component values keyed by title_type_field.code, e.g. {"lot":"12","plan":"758394"}
    title_fields      jsonb NOT NULL DEFAULT '{}'::jsonb,
    formatted_title   text,                          -- generated from title_type.format_template

    -- LPI / jurisdictional linkage (NSW Land & Property Information Lot ID etc.)
    lpi_lot_id        text,                          -- integer key supplied by LPI, held as text
    jurisdiction      text NOT NULL DEFAULT 'NSW',

    land_area         numeric,                       -- area value
    land_area_unit    text DEFAULT 'm2',             -- 'm2' | 'ha'

    geometry          jsonb,                         -- GeoJSON parcel boundary (spatial-ready)
    custom_data       jsonb NOT NULL DEFAULT '{}'::jsonb,

    status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','proposed','historical')),
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    created_by        uuid REFERENCES platform.app_user(id),
    updated_by        uuid REFERENCES platform.app_user(id)
);
CREATE INDEX idx_parcel_title_type ON property.parcel (title_type_id);
CREATE INDEX idx_parcel_lpi ON property.parcel (lpi_lot_id) WHERE lpi_lot_id IS NOT NULL;
CREATE INDEX idx_parcel_custom_gin ON property.parcel USING gin (custom_data jsonb_path_ops);
CREATE INDEX idx_parcel_title_gin ON property.parcel USING gin (title_fields jsonb_path_ops);
CREATE INDEX idx_parcel_ftitle_trgm ON property.parcel USING gin (formatted_title gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- PROPERTY (address-based record; may span one or more parcels)
-- ---------------------------------------------------------------------------
CREATE TABLE property.property (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    property_number     text NOT NULL UNIQUE,        -- auto-increment
    -- structured address components
    unit_type_id        uuid REFERENCES property.unit_type(id),
    unit_number         text,
    level_type_id       uuid REFERENCES property.level_type(id),
    level_number        text,
    house_number_from   text,
    house_number_to     text,
    house_number_suffix text,
    street_id           uuid REFERENCES property.street(id),
    property_name       text,                        -- e.g. 'Railway Lands'
    formatted_address   text,                        -- generated for display / grid

    classification_id   uuid REFERENCES meta.lookup_value(id),  -- lookup PROPERTY_CLASSIFICATION (zoning)
    rate_assessment_number text,                     -- link key to rating module / extracts

    geometry            jsonb,                       -- GeoJSON centroid / polygon
    custom_data         jsonb NOT NULL DEFAULT '{}'::jsonb,  -- resident_parking_area, bin_collection_day, collection_zone, ...

    status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','proposed','historical')),
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    created_by          uuid REFERENCES platform.app_user(id),
    updated_by          uuid REFERENCES platform.app_user(id)
);
CREATE INDEX idx_property_street ON property.property (street_id);
CREATE INDEX idx_property_classification ON property.property (classification_id);
CREATE INDEX idx_property_addr_trgm ON property.property USING gin (formatted_address gin_trgm_ops);
CREATE INDEX idx_property_custom_gin ON property.property USING gin (custom_data jsonb_path_ops);
CREATE INDEX idx_property_status ON property.property (status) WHERE status = 'active';

-- Many-to-many: a property may relate to several parcels and vice-versa.
CREATE TABLE property.property_parcel (
    property_id   uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
    parcel_id     uuid NOT NULL REFERENCES property.parcel(id) ON DELETE CASCADE,
    relationship  text NOT NULL DEFAULT 'primary' CHECK (relationship IN ('primary','part','associated')),
    PRIMARY KEY (property_id, parcel_id)
);
CREATE INDEX idx_propparcel_parcel ON property.property_parcel (parcel_id);

-- ---------------------------------------------------------------------------
-- IMPROVEMENTS (buildings / structures) with coded material & condition data
-- ---------------------------------------------------------------------------
CREATE TABLE property.improvement (
    id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    property_id              uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
    improvement_type_id      uuid REFERENCES meta.lookup_value(id),  -- IMPROVEMENT_TYPE
    classification_id        uuid REFERENCES meta.lookup_value(id),  -- IMPROVEMENT_CLASSIFICATION
    sub_type_id              uuid REFERENCES meta.lookup_value(id),  -- IMPROVEMENT_SUB_TYPE
    construction_material_id uuid REFERENCES meta.lookup_value(id),  -- CONSTRUCTION_MATERIAL
    lining_material_id       uuid REFERENCES meta.lookup_value(id),  -- LINING_MATERIAL
    ceiling_material_id      uuid REFERENCES meta.lookup_value(id),  -- CEILING_MATERIAL
    quality_of_style_id      uuid REFERENCES meta.lookup_value(id),  -- QUALITY_OF_STYLE
    condition_id             uuid REFERENCES meta.lookup_value(id),  -- IMPROVEMENT_CONDITION
    year_built               integer,
    floor_area               numeric,
    description              text,
    custom_data              jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at               timestamptz NOT NULL DEFAULT now(),
    updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_improvement_property ON property.improvement (property_id);

-- ---------------------------------------------------------------------------
-- ATTRIBUTES / MESSAGES (Authority "Attributes": coded flags that may carry
-- messages, e.g. flood-affected, heritage, printing on certificates)
-- ---------------------------------------------------------------------------
CREATE TABLE property.property_attribute (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    property_id        uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
    attribute_value_id uuid NOT NULL REFERENCES meta.lookup_value(id),  -- PROPERTY_ATTRIBUTE set
    note               text,
    message            text,                          -- free message (e.g. printed on a s10.7 certificate)
    print_on_certificate boolean NOT NULL DEFAULT false,
    start_date         date,
    end_date           date,
    created_at         timestamptz NOT NULL DEFAULT now(),
    created_by         uuid REFERENCES platform.app_user(id)
);
CREATE INDEX idx_prop_attr_property ON property.property_attribute (property_id);

-- ---------------------------------------------------------------------------
-- ATTACHMENTS / MEDIA  (honours per-field file-size limit + storage location:
-- store the bytes in the database OR keep a pointer to the file system / object
-- store, as configured on the field definition.)
-- ---------------------------------------------------------------------------
CREATE TABLE property.attachment (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    entity_code   citext NOT NULL,                   -- 'property','parcel','improvement'
    record_id     uuid NOT NULL,                     -- the owning row
    field_code    citext,                            -- which file field (meta.field_definition.code)
    file_name     text NOT NULL,
    mime_type     text NOT NULL,
    byte_size     bigint NOT NULL,
    checksum_sha256 text,
    storage       text NOT NULL CHECK (storage IN ('database','filesystem','object_store')),
    content       bytea,                             -- populated when storage = 'database'
    storage_path  text,                              -- populated when storage = 'filesystem'/'object_store'
    uploaded_by   uuid REFERENCES platform.app_user(id),
    created_at    timestamptz NOT NULL DEFAULT now(),
    CHECK (storage <> 'database' OR content IS NOT NULL),
    CHECK (storage = 'database'  OR storage_path IS NOT NULL)
);
CREATE INDEX idx_attachment_owner ON property.attachment (entity_code, record_id);

-- ---- timestamp triggers ----------------------------------------------------
CREATE TRIGGER trg_suburb_ts      BEFORE INSERT OR UPDATE ON property.suburb       FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_street_ts      BEFORE INSERT OR UPDATE ON property.street       FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_titletype_ts   BEFORE INSERT OR UPDATE ON property.title_type   FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_parcel_ts      BEFORE INSERT OR UPDATE ON property.parcel       FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_property_ts    BEFORE INSERT OR UPDATE ON property.property     FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_improvement_ts BEFORE INSERT OR UPDATE ON property.improvement  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
