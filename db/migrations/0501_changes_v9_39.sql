-- Build 39 (Changes for Claude version 9).

-- 1. AI intake: the default Claude model is Claude Haiku 5.5, which reads a sentence and a photo.
--    A council still on a retired Claude 3 or 2 model is moved to it; any other choice is kept.
UPDATE property.sr_ai_config SET model = 'claude-haiku-5-5'
 WHERE lower(coalesce(provider, '')) = 'anthropic' AND (model IS NULL OR model = '' OR model ILIKE 'claude-3%' OR model ILIKE 'claude-2%');
UPDATE property.sr_ai_config SET photo_model = NULL
 WHERE lower(coalesce(provider, '')) = 'anthropic' AND (photo_model ILIKE 'claude-3%' OR photo_model ILIKE 'claude-2%');

-- 2. A flag beside each language (the language menu and the Languages screen). The council can
--    choose another flag for a language on the Languages screen.
ALTER TABLE property.i18n_language ADD COLUMN IF NOT EXISTS flag_code text;
UPDATE property.i18n_language l SET flag_code = d.flag
  FROM (VALUES ('en','au'),('ar','sa'),('zh-Hans','cn'),('zh-Hant','tw'),('vi','vn'),('el','gr'),('it','it'),
               ('ko','kr'),('hi','in'),('ne','np'),('es','es')) AS d(code, flag)
 WHERE l.code = d.code AND l.flag_code IS NULL;

-- 3. Service Requests take their Division, Department, Section and Team from an organisation
--    structure the council chooses (the operational one, or one made for Service Requests). The
--    chosen structure's units are mirrored into the Service Request units, so routing, reporting
--    and every request already recorded keep working; the units the council kept by hand stay
--    as they were and come back if the choice is cleared.
ALTER TABLE property.sr_org_unit ADD COLUMN IF NOT EXISTS org_unit_id uuid REFERENCES property.org_unit(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_sr_org_unit_org_unit ON property.sr_org_unit(org_unit_id) WHERE org_unit_id IS NOT NULL;
ALTER TABLE property.sr_request_type ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES property.sr_org_unit(id);
CREATE TABLE IF NOT EXISTS property.sr_structure_setting (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  structure_id uuid REFERENCES property.org_structure(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO property.sr_structure_setting (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION property.sr_kind_for_level(p_kind text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE lower(coalesce(p_kind, ''))
           WHEN 'executive' THEN 'division' WHEN 'directorate' THEN 'division' WHEN 'division' THEN 'division'
           WHEN 'branch' THEN 'department' WHEN 'department' THEN 'department'
           WHEN 'section' THEN 'section'
           ELSE 'team' END;
$$;

CREATE OR REPLACE FUNCTION property.sr_sync_structure(p_structure uuid) RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int := 0;
BEGIN
  IF p_structure IS NULL THEN RETURN 0; END IF;
  -- every active unit of the structure, created or refreshed
  INSERT INTO property.sr_org_unit (code, name, kind, is_active, sort_order, org_unit_id)
  SELECT left('ST' || substr(md5(u.id::text), 1, 6) || '-' || coalesce(nullif(u.code, ''), 'UNIT'), 60), u.name, property.sr_kind_for_level(u.kind), true, coalesce(u.sort_order, 100), u.id
    FROM property.org_unit u WHERE u.structure_id = p_structure AND u.is_active
  ON CONFLICT (org_unit_id) WHERE org_unit_id IS NOT NULL
  DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind, is_active = true, sort_order = EXCLUDED.sort_order, updated_at = now();
  GET DIAGNOSTICS n = ROW_COUNT;
  -- the same parent as in the structure
  UPDATE property.sr_org_unit s SET parent_id = sp.id
    FROM property.org_unit u LEFT JOIN property.sr_org_unit sp ON sp.org_unit_id = u.parent_id
   WHERE s.org_unit_id = u.id AND u.structure_id = p_structure AND s.parent_id IS DISTINCT FROM sp.id;
  -- units of the structure that were switched off, or belong to another structure, are switched off here
  UPDATE property.sr_org_unit s SET is_active = false, updated_at = now()
    FROM property.org_unit u
   WHERE s.org_unit_id = u.id AND s.is_active AND (u.structure_id IS DISTINCT FROM p_structure OR NOT u.is_active);
  RETURN n;
END $$;
-- A unit added, renamed, moved or switched off in the chosen structure is reflected at once.
CREATE OR REPLACE FUNCTION property.trg_org_unit_sr_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM property.sr_sync_structure((SELECT structure_id FROM property.sr_structure_setting WHERE id = 1));
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_org_unit_sr_sync ON property.org_unit;
CREATE TRIGGER trg_org_unit_sr_sync AFTER INSERT OR UPDATE ON property.org_unit
  FOR EACH STATEMENT EXECUTE FUNCTION property.trg_org_unit_sr_sync();

-- ---------------------------------------------------------------------------
-- 4. Venues: "Available on public holidays" (Changes for Claude version 9, item 15).
--    Default true, so every venue keeps taking bookings on the days it did.
-- ---------------------------------------------------------------------------
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS available_public_holidays boolean NOT NULL DEFAULT true;

-- ---------------------------------------------------------------------------
-- 5. Bing Mail, EftSure and Credit Sense (Changes for Claude version 9, items 3 to 5).
--    One settings row per provider. The API key is sealed by the secret store
--    (slot vendor.apiKey) and never selected by a status read.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.vendor_integration (
  code              text PRIMARY KEY CHECK (code IN ('bingmail','eftsure','creditsense')),
  enabled           boolean NOT NULL DEFAULT false,
  settings          jsonb NOT NULL DEFAULT '{}'::jsonb,
  api_key           text,
  last_test_ok      boolean,
  last_test_at      timestamptz,
  last_test_message text,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid
);
INSERT INTO property.vendor_integration (code) VALUES ('bingmail'), ('eftsure'), ('creditsense') ON CONFLICT (code) DO NOTHING;

-- Every bank account check, whoever made it. The account number itself is not
-- kept here: `details_hash` says which BSB, account and name were checked, so a
-- later change to the supplier's details is seen as unverified.
CREATE TABLE IF NOT EXISTS property.bank_verification (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_kind   text NOT NULL CHECK (subject_kind IN ('supplier','direct_debit')),
  subject_id     uuid NOT NULL,
  provider       text NOT NULL CHECK (provider IN ('eftsure','creditsense','manual')),
  details_hash   text NOT NULL,
  bsb            text,
  account_last4  text,
  account_name   text,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','mismatch','failed')),
  reference      text,
  message        text,
  link_url       text,
  requested_at   timestamptz NOT NULL DEFAULT now(),
  completed_at   timestamptz,
  requested_by   uuid
);
CREATE INDEX IF NOT EXISTS ix_bank_verification_subject ON property.bank_verification (subject_kind, subject_id, requested_at DESC);

-- Returned mail and failover events brought in from Bing, kept so a run can be
-- read back and nothing is applied twice.
CREATE TABLE IF NOT EXISTS property.bing_mail_event (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind               text NOT NULL CHECK (kind IN ('returned','failover')),
  bing_dbid          bigint,
  epid               text,
  idx                integer,
  customer_reference text,
  reason             text,
  transport          text,
  event_at           timestamptz,
  matched_notice     boolean NOT NULL DEFAULT false,
  received_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, bing_dbid, idx)
);
