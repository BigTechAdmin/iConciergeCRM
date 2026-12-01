-- =============================================================================
-- 0004_imports.sql
-- Import staging + configurable mapping for:
--   * Property transfers (change of ownership dealings)
--   * NSW LPI title particulars, and equivalent feeds from other
--     states/territories (VIC, QLD, SA, WA, TAS, ACT, NT).
--
-- Source layouts differ per jurisdiction, so the mapping from a source feed to
-- our target fields is DATA-DRIVEN (imports.field_mapping) rather than coded.
-- All feeds link back to a parcel via a jurisdiction match key (NSW: LPI Lot ID;
-- others: their title/volume-folio reference).
-- =============================================================================

-- ---- Reusable source->target field mapping (per format, not hardcoded) ------
CREATE TABLE imports.source_format (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code          citext NOT NULL UNIQUE,      -- 'NSW_LPI_PIPE','VIC_TITLE_CSV','GENERIC_CSV'
    name          text NOT NULL,
    jurisdiction  text NOT NULL,               -- 'NSW','VIC','QLD',...
    kind          text NOT NULL CHECK (kind IN ('title_particular','property_transfer')),
    delimiter     text,                        -- '|' for LPI pipe-delimited, ',' for CSV
    has_header    boolean NOT NULL DEFAULT false,
    match_key_field text NOT NULL,             -- source field used to match a parcel (e.g. 'lot_id')
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE imports.field_mapping (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source_format_id  uuid NOT NULL REFERENCES imports.source_format(id) ON DELETE CASCADE,
    source_field      text NOT NULL,           -- name or ordinal position in the feed
    source_position   integer,                 -- for positional/pipe files
    target_entity     citext NOT NULL,         -- 'parcel','property','title_transfer'
    target_field      text NOT NULL,           -- column code or custom_data key
    target_is_custom  boolean NOT NULL DEFAULT false,  -- writes into custom_data jsonb
    transform         text,                    -- optional expr: 'trim','upper','date:DD/MM/YYYY','money'
    is_active         boolean NOT NULL DEFAULT true,
    UNIQUE (source_format_id, source_field, target_entity, target_field)
);

-- ---- Import batches ---------------------------------------------------------
CREATE TABLE imports.import_batch (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source_format_id  uuid REFERENCES imports.source_format(id),
    jurisdiction      text NOT NULL,
    kind              text NOT NULL CHECK (kind IN ('title_particular','property_transfer')),
    source_file_name  text,
    source_checksum   text,
    status            text NOT NULL DEFAULT 'received'
                      CHECK (status IN ('received','validating','validated','processing','completed','failed','partially_completed')),
    row_count         integer NOT NULL DEFAULT 0,
    matched_count     integer NOT NULL DEFAULT 0,
    error_count       integer NOT NULL DEFAULT 0,
    params            jsonb NOT NULL DEFAULT '{}'::jsonb,
    received_at       timestamptz NOT NULL DEFAULT now(),
    processed_at      timestamptz,
    created_by        uuid REFERENCES platform.app_user(id)
);
CREATE INDEX idx_import_batch_status ON imports.import_batch (status, received_at DESC);

-- ---- Individual import rows (raw + mapped + match/apply outcome) ------------
CREATE TABLE imports.import_row (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id          uuid NOT NULL REFERENCES imports.import_batch(id) ON DELETE CASCADE,
    row_number        integer NOT NULL,
    raw               jsonb NOT NULL,                -- parsed source columns
    mapped            jsonb NOT NULL DEFAULT '{}'::jsonb, -- after field_mapping applied
    match_key         text,                          -- e.g. LPI Lot ID / title reference
    matched_parcel_id uuid REFERENCES property.parcel(id),
    matched_property_id uuid REFERENCES property.property(id),
    status            text NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','matched','unmatched','error','applied','skipped')),
    error_message     text,
    created_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (batch_id, row_number)
);
CREATE INDEX idx_import_row_batch ON imports.import_row (batch_id, status);
CREATE INDEX idx_import_row_matchkey ON imports.import_row (match_key);

-- ---- Property transfers (change of ownership) staging -----------------------
CREATE TABLE imports.property_transfer (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id          uuid REFERENCES imports.import_batch(id) ON DELETE SET NULL,
    import_row_id     uuid REFERENCES imports.import_row(id) ON DELETE SET NULL,
    jurisdiction      text NOT NULL,
    match_key         text,                          -- LPI Lot ID / title reference
    matched_parcel_id uuid REFERENCES property.parcel(id),
    dealing_number    text,                          -- LPI dealing / registered dealing no.
    title_reference   text,                          -- e.g. '12/DP758394' or volume/folio
    transfer_date     date,
    settlement_date   date,
    consideration     numeric,                       -- sale price / consideration
    transferors       jsonb NOT NULL DEFAULT '[]'::jsonb, -- [{name, ...}] outgoing owners
    transferees       jsonb NOT NULL DEFAULT '[]'::jsonb, -- [{name, ...}] incoming owners
    status            text NOT NULL DEFAULT 'staged'
                      CHECK (status IN ('staged','applied','rejected')),
    applied_at        timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_transfer_parcel ON imports.property_transfer (matched_parcel_id);
CREATE INDEX idx_transfer_matchkey ON imports.property_transfer (match_key);

CREATE TRIGGER trg_srcfmt_ts BEFORE INSERT OR UPDATE ON imports.source_format FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
