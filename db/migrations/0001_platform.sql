-- =============================================================================
-- 0001_platform.sql
-- Platform foundation: extensions, schemas, council instance, users, roles.
--
-- Deployment model: ONE DATABASE PER COUNCIL. Every object below lives inside a
-- single council's database. A separate lightweight "control plane" registry
-- (outside this DB) maps council -> connection string; the API resolves the
-- tenant per-request and connects to the correct database. This file is the
-- per-council baseline that every council database starts from.
-- =============================================================================

-- ---- Extensions ------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS "pgcrypto";      -- gen_random_uuid(), crypt()
CREATE EXTENSION IF NOT EXISTS "citext";        -- case-insensitive text (emails, codes)
CREATE EXTENSION IF NOT EXISTS "pg_trgm";       -- trigram indexes for fast ILIKE filtering
CREATE EXTENSION IF NOT EXISTS "btree_gin";     -- composite GIN (jsonb + scalar) indexes

-- ---- Schemas ---------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS platform;   -- council instance, security, users
CREATE SCHEMA IF NOT EXISTS meta;       -- metadata-driven field/config engine
CREATE SCHEMA IF NOT EXISTS property;   -- core property/parcel/title/street data
CREATE SCHEMA IF NOT EXISTS imports;    -- transfer + title-particular import staging
CREATE SCHEMA IF NOT EXISTS audit;      -- change history

COMMENT ON SCHEMA platform IS 'Council instance metadata, security and users.';
COMMENT ON SCHEMA meta     IS 'Metadata-driven field configuration engine. Drives validation, UI, labels, formats, masks, sequences.';
COMMENT ON SCHEMA property IS 'Core property module: parcels, titles, addresses, streets, improvements, attributes.';
COMMENT ON SCHEMA imports  IS 'Import staging for property transfers and jurisdictional title particulars (NSW LPI + other states).';
COMMENT ON SCHEMA audit    IS 'Row-level change history for all auditable entities.';

-- ---- Shared helper: updated_at trigger -------------------------------------
CREATE OR REPLACE FUNCTION platform.set_row_timestamps()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT') THEN
    NEW.created_at := COALESCE(NEW.created_at, now());
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- ---- Council instance (single logical row per database) --------------------
CREATE TABLE platform.council (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code                citext NOT NULL UNIQUE,          -- e.g. 'ARMIDALE'
    name                text   NOT NULL,                 -- 'Armidale Regional Council'
    jurisdiction        text   NOT NULL DEFAULT 'NSW',   -- default title jurisdiction
    timezone            text   NOT NULL DEFAULT 'Australia/Sydney',
    settings            jsonb  NOT NULL DEFAULT '{}'::jsonb,  -- instance-level config, nothing hardcoded
    is_active           boolean NOT NULL DEFAULT true,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE platform.council IS 'The single council that owns this database (one database per council).';

-- ---- Users -----------------------------------------------------------------
CREATE TABLE platform.app_user (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username            citext NOT NULL UNIQUE,
    email               citext NOT NULL UNIQUE,
    display_name        text   NOT NULL,
    password_hash       text,                            -- null when federated (SSO/SAML/OIDC)
    external_idp        text,                            -- IdP identifier when federated
    is_service_account  boolean NOT NULL DEFAULT false,
    is_active           boolean NOT NULL DEFAULT true,
    last_login_at       timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ---- Roles & permissions (RBAC; nothing hardcoded in app code) -------------
CREATE TABLE platform.role (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code                citext NOT NULL UNIQUE,          -- 'PROPERTY_OFFICER'
    name                text   NOT NULL,
    description         text,
    is_system           boolean NOT NULL DEFAULT false,  -- protects built-in roles from deletion
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform.permission (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code                citext NOT NULL UNIQUE,          -- 'property.parcel.edit'
    description         text,
    created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform.role_permission (
    role_id             uuid NOT NULL REFERENCES platform.role(id) ON DELETE CASCADE,
    permission_id       uuid NOT NULL REFERENCES platform.permission(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE platform.user_role (
    user_id             uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
    role_id             uuid NOT NULL REFERENCES platform.role(id) ON DELETE CASCADE,
    granted_at          timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, role_id)
);

-- ---- Triggers --------------------------------------------------------------
CREATE TRIGGER trg_council_ts   BEFORE INSERT OR UPDATE ON platform.council   FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_app_user_ts  BEFORE INSERT OR UPDATE ON platform.app_user  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_role_ts      BEFORE INSERT OR UPDATE ON platform.role      FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

CREATE INDEX idx_app_user_active ON platform.app_user (is_active) WHERE is_active;
