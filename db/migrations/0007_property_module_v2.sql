-- =============================================================================
-- 0007_property_module_v2.sql
-- Property module fully-functional upgrade:
--   * rename the default grid view to "Property"
--   * richer configurable title types (6 fields w/ usage flag + short label; strata)
--   * subdivision & consolidation engine (Torrens + strata with unit entitlements)
--   * module links: customers/owners (Customer module) + rate assessments (Rates)
--   * numbering scheme for parcel transactions
-- Additive migration — applies on top of an existing council database.
-- =============================================================================

-- ---- Rename the search screen from "All Properties" to "Property" ----------
UPDATE meta.grid_view SET name = 'Property' WHERE code = 'ALL_PROPERTIES';

-- ---- Richer, configurable title types (per Authority i_pr047 / i_pr082) -----
ALTER TABLE property.title_type
    ADD COLUMN IF NOT EXISTS is_strata   boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS strata_kind char(1) CHECK (strata_kind IN ('C','S')); -- C=company, S=strata

ALTER TABLE property.title_type_field
    ADD COLUMN IF NOT EXISTS short_label text,
    -- N = not used, Y = may be entered, R = required (Authority "Flag")
    ADD COLUMN IF NOT EXISTS usage char(1) NOT NULL DEFAULT 'Y' CHECK (usage IN ('N','Y','R'));

-- Keep the boolean is_required in sync with usage for existing rows
UPDATE property.title_type_field SET usage = 'R' WHERE is_required AND usage <> 'R';

-- ---- Customer module (stub) + owner/ratepayer links to property ------------
CREATE TABLE IF NOT EXISTS property.customer (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_number text UNIQUE,
    full_name     text NOT NULL,
    kind          text NOT NULL DEFAULT 'person' CHECK (kind IN ('person','organisation')),
    email         citext,
    phone         text,
    custom_data   jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

-- A property links to many customers in different roles (owner, ratepayer, ...)
CREATE TABLE IF NOT EXISTS property.property_role (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    property_id   uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
    customer_id   uuid NOT NULL REFERENCES property.customer(id),
    role          text NOT NULL CHECK (role IN ('owner','ratepayer','occupier','agent','notice')),
    ownership_share numeric,               -- for tenants-in-common (e.g. 0.5)
    start_date    date NOT NULL DEFAULT current_date,
    end_date      date,
    is_current    boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_property_role_property ON property.property_role (property_id) WHERE is_current;
CREATE INDEX IF NOT EXISTS idx_property_role_customer ON property.property_role (customer_id);

-- ---- Rates module (stub) — assessment linked to a property -----------------
CREATE TABLE IF NOT EXISTS property.rate_assessment (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    assessment_number text UNIQUE NOT NULL,
    property_id       uuid REFERENCES property.property(id) ON DELETE SET NULL,
    rateable_value    numeric,
    rating_category   text,
    balance           numeric NOT NULL DEFAULT 0,
    -- share of a parent valuation, apportioned by strata unit entitlement
    entitlement_share numeric,
    is_active         boolean NOT NULL DEFAULT true,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rate_assessment_property ON property.rate_assessment (property_id);

-- ---- Parcel transactions: subdivision & consolidation ----------------------
CREATE TABLE property.parcel_transaction (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    transaction_number    text UNIQUE NOT NULL,     -- configurable numbering
    type                  text NOT NULL CHECK (type IN ('subdivision_torrens','subdivision_strata','consolidation')),
    status                text NOT NULL DEFAULT 'registered' CHECK (status IN ('proposed','registered','cancelled')),
    plan_type             text,                       -- 'DP' | 'SP'
    plan_number           text,                       -- new Deposited/Strata Plan number
    aggregate_entitlement numeric,                    -- strata: total unit entitlement (lots must sum to this)
    effective_date        date NOT NULL DEFAULT current_date,
    registered_date       date,
    description           text,
    created_at            timestamptz NOT NULL DEFAULT now(),
    created_by            uuid REFERENCES platform.app_user(id),
    updated_at            timestamptz NOT NULL DEFAULT now()
);

-- Parcels going IN to the transaction (parents)
CREATE TABLE property.parcel_transaction_input (
    transaction_id  uuid NOT NULL REFERENCES property.parcel_transaction(id) ON DELETE CASCADE,
    parcel_id       uuid NOT NULL REFERENCES property.parcel(id),
    PRIMARY KEY (transaction_id, parcel_id)
);

-- Parcels/properties coming OUT of the transaction (children)
CREATE TABLE property.parcel_transaction_output (
    transaction_id   uuid NOT NULL REFERENCES property.parcel_transaction(id) ON DELETE CASCADE,
    parcel_id        uuid NOT NULL REFERENCES property.parcel(id),
    property_id      uuid REFERENCES property.property(id),
    unit_entitlement numeric,                          -- strata unit lot entitlement
    PRIMARY KEY (transaction_id, parcel_id)
);

-- Provenance on the parcel itself
ALTER TABLE property.parcel
    ADD COLUMN IF NOT EXISTS created_by_transaction_id     uuid REFERENCES property.parcel_transaction(id),
    ADD COLUMN IF NOT EXISTS superseded_by_transaction_id  uuid REFERENCES property.parcel_transaction(id),
    ADD COLUMN IF NOT EXISTS unit_entitlement              numeric,   -- strata lots
    ADD COLUMN IF NOT EXISTS strata_transaction_id         uuid REFERENCES property.parcel_transaction(id); -- the SP this lot belongs to

CREATE INDEX IF NOT EXISTS idx_parcel_superseded ON property.parcel (superseded_by_transaction_id);
CREATE INDEX IF NOT EXISTS idx_parcel_strata ON property.parcel (strata_transaction_id);

CREATE TRIGGER trg_customer_ts   BEFORE INSERT OR UPDATE ON property.customer          FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_rateasmt_ts   BEFORE INSERT OR UPDATE ON property.rate_assessment   FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_ptxn_ts       BEFORE INSERT OR UPDATE ON property.parcel_transaction FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_audit_ptxn    AFTER INSERT OR UPDATE OR DELETE ON property.parcel_transaction FOR EACH ROW EXECUTE FUNCTION audit.log_change();
