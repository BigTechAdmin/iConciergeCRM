-- =============================================================================
-- 0454_cm_live_connector.sql
--
-- THE LIVE CONTENT MANAGER CONNECTOR (BTC-SPEC-CRM-001, CRM-11).
--
-- 0238 fed a council's records system through a watched folder, and said why:
-- every EDRMS has an ingestion folder, and a folder needs no credential and no
-- outbound call. That stays, unchanged, as the FALLBACK. What this adds is the
-- route CRM-11 asks for: iConciergeCRM creates the record in OpenText Content
-- Manager itself, through its Service API, uploads the document, and has the
-- record number back in the same second, on the item it belongs to.
--
-- ONE QUEUE, TWO ROUTES. A document is queued by being described (0238's
-- trigger), exactly as before. The live connector and the drop writer then work
-- the SAME platform.edrms_capture rows:
--
--   * live connector on:  it takes every pending row. A row it cannot send after
--     `max_attempts` tries is either handed to the drop folder (`fell_back_at`,
--     when fallback is on) or marked failed for a person, never dropped.
--   * live connector off: the drop writer works exactly as it did.
--
-- Custody still passes in ONE place, platform.edrms_take_custody(), and only on
-- a record number Content Manager actually returned. The written-row rule is
-- relaxed for the live route only: a row sent through the API has no file in a
-- folder, it has a record created by an API call, and `sent_via` says which.
--
-- WHAT IS NOT HERE: THE ADDRESS. The Service API's address is declared in the
-- environment file (CM_SERVICEAPI_URL) by whoever installed iConciergeCRM, the
-- same rule as EDRMS_DROP_ROOTS: an address typed on a screen and called by an
-- unattended process with a stored credential is a way into the council's
-- network. The credential is typed on the screen and sealed (secret-store.ts).
--
-- Additive and idempotent.
-- =============================================================================

-- ---- 1. The capture rows learn which route they took ------------------------
ALTER TABLE platform.edrms_capture
  ADD COLUMN IF NOT EXISTS sent_via        text,
  ADD COLUMN IF NOT EXISTS api_attempts    int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS api_next_at     timestamptz,
  ADD COLUMN IF NOT EXISTS api_last_error  text,
  ADD COLUMN IF NOT EXISTS api_lease_until timestamptz,
  ADD COLUMN IF NOT EXISTS fell_back_at    timestamptz,
  ADD COLUMN IF NOT EXISTS item_kind       text,
  ADD COLUMN IF NOT EXISTS item_id         uuid;

DO $$ BEGIN
  ALTER TABLE platform.edrms_capture ADD CONSTRAINT edrms_capture_sent_via_chk
    CHECK (sent_via IS NULL OR sent_via IN ('drop', 'api'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A row sent through the API has no file in a folder. Everything else about the
-- written-row rule stands: a checksum and a time, for every route.
ALTER TABLE platform.edrms_capture DROP CONSTRAINT IF EXISTS edrms_capture_written_chk;
ALTER TABLE platform.edrms_capture ADD CONSTRAINT edrms_capture_written_chk CHECK (
  status NOT IN ('written', 'captured')
  OR (checksum_sha256 IS NOT NULL AND written_at IS NOT NULL
      AND (sent_via = 'api' OR document_path IS NOT NULL)));

CREATE INDEX IF NOT EXISTS idx_edrms_capture_api_due
  ON platform.edrms_capture (api_next_at NULLS FIRST, queued_at)
  WHERE status = 'pending' AND fell_back_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_edrms_capture_item
  ON platform.edrms_capture (item_kind, item_id) WHERE item_id IS NOT NULL;

-- ---- 2. The connection -------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.cm_connector_config (
  id                 int PRIMARY KEY DEFAULT 1,
  enabled            boolean NOT NULL DEFAULT false,
  /* 'basic': a Content Manager user name and password, over https.
     'bearer': a token issued by the council's identity provider (OpenText
     Directory Services or ADFS) for the Service API. */
  auth_kind          text NOT NULL DEFAULT 'basic',
  username           text,
  /* Sealed by secret-store.ts (slot cm.secret). Never returned to a screen. */
  secret             text,
  /* The web client, for "Open in Content Manager" links. Optional: without it
     the document opens through iConciergeCRM. */
  web_client_url     text,
  timeout_ms         int NOT NULL DEFAULT 30000,
  max_attempts       int NOT NULL DEFAULT 6,
  fallback_to_drop   boolean NOT NULL DEFAULT true,
  /* Security levels every staff member may see in the Related documents panel.
     Anything else needs disposal.view or admin.config. */
  open_security_levels text[] NOT NULL DEFAULT ARRAY['Unrestricted']::text[],
  /* The search clause Content Manager uses for a record's external reference,
     used to find a record a lost reply had already created. */
  extref_clause      text NOT NULL DEFAULT 'externalId',
  /* Which environment and which database switched this on. A pass refuses when
     either differs: a test copy restored from production must not send the
     council's documents into production's records system a second time. */
  bound_environment  text,
  bound_instance     text,
  last_test_at       timestamptz,
  last_test_ok       boolean,
  last_test_detail   text,
  updated_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cm_config_singleton CHECK (id = 1),
  CONSTRAINT cm_config_auth_chk CHECK (auth_kind IN ('basic', 'bearer')),
  CONSTRAINT cm_config_timeout_chk CHECK (timeout_ms BETWEEN 2000 AND 300000),
  CONSTRAINT cm_config_attempts_chk CHECK (max_attempts BETWEEN 1 AND 50),
  CONSTRAINT cm_config_enabled_chk CHECK (
    NOT enabled OR (bound_environment IS NOT NULL AND bound_instance IS NOT NULL AND secret IS NOT NULL
                    AND (auth_kind = 'bearer' OR (username IS NOT NULL AND btrim(username) <> ''))))
);
INSERT INTO platform.cm_connector_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ---- 3. Where each kind of item goes ----------------------------------------
/* One row per kind of iConciergeCRM item. `default` catches anything else that
   is described as a record. The document's OWN record type (0234's
   edrms_record_type) wins over the mapping's, as it does for the drop folder. */
CREATE TABLE IF NOT EXISTS platform.cm_mapping (
  item_kind              text PRIMARY KEY,
  record_type            text NOT NULL,
  classification         text,
  security_level         text,
  /* 'none': records go in no container. 'fixed': into one container record.
     'per_item': into a container made once per customer, property, request or
     complaint, and remembered in platform.cm_container. */
  container_mode         text NOT NULL DEFAULT 'per_item',
  fixed_container        text,
  container_record_type  text,
  /* Additional fields: { "<Content Manager field>": "<token>" }, tokens from a
     fixed list (cm-live.service.ts, FIELD_TOKENS). Not a template language. */
  additional_fields      jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cm_mapping_kind_chk CHECK (item_kind IN ('customer', 'property', 'service_request', 'complaint', 'default')),
  CONSTRAINT cm_mapping_mode_chk CHECK (container_mode IN ('none', 'fixed', 'per_item')),
  CONSTRAINT cm_mapping_fixed_chk CHECK (container_mode <> 'fixed' OR (fixed_container IS NOT NULL AND btrim(fixed_container) <> '')),
  CONSTRAINT cm_mapping_per_item_chk CHECK (container_mode <> 'per_item' OR (container_record_type IS NOT NULL AND btrim(container_record_type) <> '')),
  CONSTRAINT cm_mapping_fields_chk CHECK (jsonb_typeof(additional_fields) = 'object')
);

-- ---- 4. The containers it has made ------------------------------------------
CREATE TABLE IF NOT EXISTS platform.cm_container (
  item_kind      text NOT NULL,
  item_id        uuid NOT NULL,
  record_uri     text NOT NULL,
  record_number  text NOT NULL,
  title          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_kind, item_id)
);

-- ---- 5. Every call, for the error report ------------------------------------
/* What was asked, how long it took and what came back. Never the credential,
   never the document's bytes. A record number recorded here before custody is
   taken is how a reply lost between Content Manager and the database is
   recovered without creating the record twice. */
CREATE TABLE IF NOT EXISTS platform.cm_call_log (
  id             bigserial PRIMARY KEY,
  at             timestamptz NOT NULL DEFAULT now(),
  op             text NOT NULL,
  capture_token  text,
  http_status    int,
  ms             int,
  ok             boolean NOT NULL,
  record_uri     text,
  record_number  text,
  detail         text
);
CREATE INDEX IF NOT EXISTS idx_cm_call_log_at ON platform.cm_call_log (at DESC);
CREATE INDEX IF NOT EXISTS idx_cm_call_log_token ON platform.cm_call_log (capture_token) WHERE capture_token IS NOT NULL;

-- ---- 6. The queue fills for either route ------------------------------------
CREATE OR REPLACE FUNCTION platform.edrms_enqueue_described() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  drop_on boolean;
  live_on boolean;
BEGIN
  IF NEW.custodian <> 'lgerp' THEN RETURN NEW; END IF;
  SELECT enabled INTO drop_on FROM platform.edrms_drop_config WHERE id = 1;
  SELECT enabled INTO live_on FROM platform.cm_connector_config WHERE id = 1;
  IF NOT COALESCE(drop_on, false) AND NOT COALESCE(live_on, false) THEN RETURN NEW; END IF;

  INSERT INTO platform.edrms_capture
    (capture_token, blob_table, blob_column, row_id,
     register_code, external_container, title, security_marking)
  VALUES
    ('lg-' || encode(gen_random_bytes(4), 'hex') || '-' || encode(gen_random_bytes(4), 'hex'),
     NEW.blob_table, NEW.blob_column, NEW.row_id,
     NEW.register_code, NEW.external_container, NEW.title, NEW.security_marking)
  ON CONFLICT (blob_table, blob_column, row_id) WHERE status <> 'captured' DO NOTHING;

  RETURN NEW;
END
$$;
