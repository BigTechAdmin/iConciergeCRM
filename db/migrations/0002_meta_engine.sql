-- =============================================================================
-- 0002_meta_engine.sql
-- The metadata-driven field configuration engine.
--
-- This is the heart of the system. NOTHING about fields is hardcoded in
-- application code. Every field -- whether a core field shipped with the system
-- or a custom field a council administrator creates at runtime -- is described
-- by a row in meta.field_definition. The API, web UI and mobile app all read
-- this metadata to decide how to validate, format, label, mask, default,
-- calculate, colour and store each field.
--
-- Implements every configuration option required:
--   * Mandatory                * Input masks
--   * Initial value            * UI presentation rules (e.g. red for negatives)
--   * Calculated (biz logic)   * Validate as: Regex
--   * Format + error message   * Auto-increment numeric values
--   * Empty text               * Changeable form & query labels
--   * Hint text                * File size limits + DB-or-filesystem storage
-- =============================================================================

-- ---- Base data-type taxonomy (DB-driven, extensible, not hardcoded) --------
CREATE TABLE meta.data_type (
    code            citext PRIMARY KEY,      -- 'string','integer','decimal','boolean','date',...
    name            text   NOT NULL,
    -- how a value of this type is physically kept when stored in a jsonb bag,
    -- and which postgres column type is used when promoted to a real column
    pg_column_type  text   NOT NULL,         -- 'text','bigint','numeric','boolean','date','timestamptz','jsonb','uuid'
    is_numeric      boolean NOT NULL DEFAULT false,
    is_temporal     boolean NOT NULL DEFAULT false,
    supports_mask   boolean NOT NULL DEFAULT false,
    supports_lookup boolean NOT NULL DEFAULT false,
    supports_file   boolean NOT NULL DEFAULT false,
    sort_order      integer NOT NULL DEFAULT 0
);

INSERT INTO meta.data_type (code, name, pg_column_type, is_numeric, is_temporal, supports_mask, supports_lookup, supports_file, sort_order) VALUES
    ('string',    'Text (alphanumeric)',        'text',        false, false, true,  false, false, 10),
    ('integer',   'Whole number',               'bigint',      true,  false, true,  false, false, 20),
    ('decimal',   'Decimal number',             'numeric',     true,  false, true,  false, false, 30),
    ('money',     'Currency',                   'numeric',     true,  false, true,  false, false, 40),
    ('boolean',   'Yes / No',                   'boolean',     false, false, false, false, false, 50),
    ('date',      'Date',                       'date',        false, true,  true,  false, false, 60),
    ('datetime',  'Date & time',                'timestamptz', false, true,  true,  false, false, 70),
    ('time',      'Time',                       'time',        false, true,  true,  false, false, 80),
    ('html',      'Rich text (HTML)',           'text',        false, false, false, false, false, 90),
    ('lookup',    'Coded value (lookup list)',  'text',        false, false, false, true,  false, 100),
    ('reference', 'Reference to another record','uuid',        false, false, false, false, false, 110),
    ('file',      'File / media',               'jsonb',       false, false, false, false, true,  120),
    ('json',      'Structured (JSON)',          'jsonb',       false, false, false, false, false, 130),
    ('geometry',  'Spatial geometry (GeoJSON)', 'jsonb',       false, false, false, false, false, 140);

-- ---- Logical entities that fields hang off ---------------------------------
CREATE TABLE meta.entity_definition (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code                citext NOT NULL UNIQUE,      -- 'property','parcel','title','street','improvement'
    name                text   NOT NULL,             -- 'Property'
    plural_name         text   NOT NULL,             -- 'Properties'
    -- physical home of the entity's built-in columns
    schema_name         text   NOT NULL,             -- e.g. 'property'
    table_name          text   NOT NULL,             -- e.g. 'property'
    -- jsonb column on that table where custom-field values are stored
    custom_data_column  text   NOT NULL DEFAULT 'custom_data',
    is_custom           boolean NOT NULL DEFAULT false,  -- entity created by an admin
    description         text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (schema_name, table_name)
);

-- ---- Sequence generators (drive auto-increment numeric fields) -------------
CREATE TABLE meta.sequence_generator (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code                citext NOT NULL UNIQUE,      -- 'PARCEL_NUMBER'
    name                text   NOT NULL,
    prefix              text   NOT NULL DEFAULT '',
    suffix              text   NOT NULL DEFAULT '',
    next_value          bigint NOT NULL DEFAULT 1,
    increment_by        integer NOT NULL DEFAULT 1,
    min_digits          integer NOT NULL DEFAULT 0,  -- zero-pad width, 0 = no padding
    reset_scope         text,                        -- null | 'year' | 'financial_year' | 'month'
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Atomically fetch and advance a sequence; returns the formatted value.
CREATE OR REPLACE FUNCTION meta.next_sequence_value(p_code citext)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
    v_rec   meta.sequence_generator%ROWTYPE;
    v_num   bigint;
BEGIN
    -- row lock guarantees uniqueness under high concurrency (200+ users)
    SELECT * INTO v_rec FROM meta.sequence_generator WHERE code = p_code FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unknown sequence generator: %', p_code;
    END IF;
    v_num := v_rec.next_value;
    UPDATE meta.sequence_generator
       SET next_value = v_num + increment_by, updated_at = now()
     WHERE id = v_rec.id;
    RETURN v_rec.prefix
        || CASE WHEN v_rec.min_digits > 0
                THEN lpad(v_num::text, v_rec.min_digits, '0')
                ELSE v_num::text END
        || v_rec.suffix;
END;
$$;

-- ---- Lookup lists (coded values: title types, materials, zones, ...) --------
CREATE TABLE meta.lookup_set (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code                citext NOT NULL UNIQUE,      -- 'CONSTRUCTION_MATERIAL'
    name                text   NOT NULL,
    description         text,
    is_hierarchical     boolean NOT NULL DEFAULT false,
    is_system           boolean NOT NULL DEFAULT false,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE meta.lookup_value (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    lookup_set_id       uuid NOT NULL REFERENCES meta.lookup_set(id) ON DELETE CASCADE,
    code                citext NOT NULL,             -- 'BRICK'
    label               text   NOT NULL,             -- 'Brick'
    parent_value_id     uuid REFERENCES meta.lookup_value(id) ON DELETE CASCADE, -- hierarchy
    sort_order          integer NOT NULL DEFAULT 0,
    is_active           boolean NOT NULL DEFAULT true,
    attributes          jsonb  NOT NULL DEFAULT '{}'::jsonb,  -- arbitrary extra props per value
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (lookup_set_id, code)
);
CREATE INDEX idx_lookup_value_set ON meta.lookup_value (lookup_set_id, sort_order) WHERE is_active;

-- ---- FIELD DEFINITION: the complete per-field configuration -----------------
CREATE TABLE meta.field_definition (
    id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    entity_id               uuid NOT NULL REFERENCES meta.entity_definition(id) ON DELETE CASCADE,
    code                    citext NOT NULL,             -- machine name, unique per entity
    data_type_code          citext NOT NULL REFERENCES meta.data_type(code),

    -- Where the value physically lives:
    --   'column'  -> a real column on the entity's table (storage_column)
    --   'jsonb'   -> a key inside the entity's custom_data jsonb bag (for custom fields)
    --   'virtual' -> not stored; derived at read time (calculated)
    storage_kind            text NOT NULL DEFAULT 'jsonb'
                            CHECK (storage_kind IN ('column','jsonb','virtual')),
    storage_column          text,                        -- required when storage_kind='column'
    is_custom               boolean NOT NULL DEFAULT true,   -- admin-created vs system-shipped
    is_system               boolean NOT NULL DEFAULT false,  -- protected core field

    -- Labels (changeable form & query labels) --------------------------------
    form_label              text NOT NULL,               -- label on data-entry forms
    query_label             text,                        -- label on grids / query screens (defaults to form_label)
    field_group             text,                        -- tab / section grouping on forms

    -- Behaviour --------------------------------------------------------------
    is_mandatory            boolean NOT NULL DEFAULT false,
    is_readonly             boolean NOT NULL DEFAULT false,
    is_visible              boolean NOT NULL DEFAULT true,
    is_unique               boolean NOT NULL DEFAULT false,
    display_order           integer NOT NULL DEFAULT 0,

    -- Initial value ----------------------------------------------------------
    -- Interpreted per data_type. Supports tokens resolved at init time:
    --   {TODAY} {NOW} {USER} {COUNCIL} {SEQ}  or a literal (e.g. 'No', '0', 'true')
    initial_value           text,

    -- Calculated (business logic) -------------------------------------------
    is_calculated           boolean NOT NULL DEFAULT false,
    calculation_language    text CHECK (calculation_language IN ('sql','jsonlogic','expr')),
    calculation_expression  text,

    -- Format + error handling ------------------------------------------------
    format_pattern          text,   -- e.g. 'DD/MM/YYYY', '#,##0.00', 'UPPER'
    format_error_message    text,   -- shown when the value cannot be parsed/formatted

    -- Placeholder / help -----------------------------------------------------
    empty_text              text,   -- placeholder shown when the field is empty
    hint_text               text,   -- helper/tooltip text

    -- Input mask (numeric fields such as phone numbers) ----------------------
    input_mask              text,   -- e.g. '(##) #### ####', '####-####'

    -- Regex validation -------------------------------------------------------
    validation_regex        text,
    validation_error_message text,

    -- Range / length constraints --------------------------------------------
    min_value               numeric,
    max_value               numeric,
    min_length              integer,
    max_length              integer,

    -- Auto-increment ---------------------------------------------------------
    auto_increment          boolean NOT NULL DEFAULT false,
    sequence_id             uuid REFERENCES meta.sequence_generator(id),

    -- Lookup / reference wiring ---------------------------------------------
    lookup_set_id           uuid REFERENCES meta.lookup_set(id),
    reference_entity_id     uuid REFERENCES meta.entity_definition(id),

    -- File / media fields ----------------------------------------------------
    file_max_bytes          bigint,                       -- size limit for image/media capture
    file_allowed_types      text[],                       -- e.g. '{image/jpeg,image/png,application/pdf}'
    file_storage            text CHECK (file_storage IN ('database','filesystem','object_store')),

    created_at              timestamptz NOT NULL DEFAULT now(),
    updated_at              timestamptz NOT NULL DEFAULT now(),

    UNIQUE (entity_id, code),
    CHECK (storage_kind <> 'column' OR storage_column IS NOT NULL),
    CHECK (NOT auto_increment OR sequence_id IS NOT NULL),
    CHECK (data_type_code <> 'lookup' OR lookup_set_id IS NOT NULL),
    CHECK (NOT is_calculated OR calculation_expression IS NOT NULL)
);
CREATE INDEX idx_field_def_entity ON meta.field_definition (entity_id, display_order);

COMMENT ON COLUMN meta.field_definition.storage_kind IS
  'column = real table column; jsonb = key in the entity custom_data bag (custom fields); virtual = calculated at read time.';
COMMENT ON COLUMN meta.field_definition.initial_value IS
  'Default applied on initialise. Tokens: {TODAY} {NOW} {USER} {COUNCIL} {SEQ}. Otherwise a literal parsed per data type.';

-- ---- UI presentation rules (conditional styling, e.g. red for negatives) ---
CREATE TABLE meta.ui_presentation_rule (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    field_id            uuid NOT NULL REFERENCES meta.field_definition(id) ON DELETE CASCADE,
    name                text NOT NULL,
    -- condition evaluated against the field value / row (jsonlogic or simple expr)
    condition_language  text NOT NULL DEFAULT 'expr' CHECK (condition_language IN ('jsonlogic','expr')),
    condition_expression text NOT NULL,                 -- e.g. 'value < 0'
    -- style to apply when the condition is true
    style               jsonb NOT NULL DEFAULT '{}'::jsonb, -- {"color":"#c0392b","fontWeight":"bold","icon":"warning"}
    priority            integer NOT NULL DEFAULT 0,      -- higher wins on conflict
    is_active           boolean NOT NULL DEFAULT true,
    created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_ui_rule_field ON meta.ui_presentation_rule (field_id, priority DESC) WHERE is_active;

-- ---- Grid views: define the filter-header + cog-menu search screens ---------
-- Every search screen in the system (per the iConcierge pattern) is described
-- here: which columns show, in what order, which are filterable, and which
-- row actions appear in the cog menu.
CREATE TABLE meta.grid_view (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    entity_id           uuid NOT NULL REFERENCES meta.entity_definition(id) ON DELETE CASCADE,
    code                citext NOT NULL UNIQUE,          -- 'ALL_PROPERTIES'
    name                text   NOT NULL,                 -- 'All Properties'
    is_default          boolean NOT NULL DEFAULT false,
    page_size           integer NOT NULL DEFAULT 20,
    row_actions         jsonb  NOT NULL DEFAULT '[]'::jsonb, -- cog-menu actions [{code,label,icon,permission}]
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE meta.grid_column (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    grid_view_id        uuid NOT NULL REFERENCES meta.grid_view(id) ON DELETE CASCADE,
    field_id            uuid NOT NULL REFERENCES meta.field_definition(id) ON DELETE CASCADE,
    header_label        text,                            -- overrides field query_label if set
    display_order       integer NOT NULL DEFAULT 0,
    width               integer,
    is_filterable       boolean NOT NULL DEFAULT true,   -- shows the filter box under the header
    is_sortable         boolean NOT NULL DEFAULT true,
    filter_operator     text NOT NULL DEFAULT 'contains' -- default filter behaviour for this column
                        CHECK (filter_operator IN ('contains','equals','startsWith','gte','lte','between')),
    UNIQUE (grid_view_id, field_id)
);

CREATE TRIGGER trg_entity_ts   BEFORE INSERT OR UPDATE ON meta.entity_definition  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_field_ts    BEFORE INSERT OR UPDATE ON meta.field_definition   FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_lookupset_ts BEFORE INSERT OR UPDATE ON meta.lookup_set        FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_lookupval_ts BEFORE INSERT OR UPDATE ON meta.lookup_value      FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_seq_ts      BEFORE INSERT OR UPDATE ON meta.sequence_generator FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_gridview_ts BEFORE INSERT OR UPDATE ON meta.grid_view          FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
