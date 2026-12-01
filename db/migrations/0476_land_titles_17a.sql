-- =============================================================================
-- 0476: The land titles register (build 17a, the first of the Norfolk Island
-- build-outs Gloria asked for on 16 November).
--
-- Until now a land title dealing was a generic "service record" with a fee:
-- nothing held the title itself, so nothing could say who owns a portion,
-- what is registered against it, or register a dealing so that it changes
-- either. This is the register.
--
--   land_title             one title: its reference, the land, the property
--                          it is in the council's property register
--   land_title_proprietor  who holds it and in what shares; a proprietor is
--                          never edited away, a registered dealing ENDS the
--                          old holding and starts the new one, so the history
--                          is the register
--   land_title_interest    a mortgage, lease, caveat, easement or covenant
--                          registered against the title, until discharged
--   land_dealing           a dealing lodged for registration, examined,
--                          requisitioned, then registered or rejected, in the
--                          order lodged
--   land_title_search      a search asked for, and the certificate issued
--                          (a snapshot of the register at that moment)
--   land_title_fee         the council's fee for each kind of dealing and for
--                          a search, used only once the council confirms it
--
-- The product does not assert the law: the fees, and the rules a registrar
-- applies, are the council's to confirm. Two rules every Torrens register
-- shares are enforced because getting them wrong corrupts the register:
-- dealings on a title register in the order lodged, and a dealing cannot be
-- registered over a current caveat unless the registrar records that the
-- caveator's consent is held or the caveat has lapsed.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.land_title (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title_ref        text NOT NULL,
  property_id      uuid REFERENCES property.property(id),
  land_description text NOT NULL,
  area_sqm         numeric(14,2),
  status           text NOT NULL DEFAULT 'current',
  notes            text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT land_title_status_chk CHECK (status IN ('current','cancelled')),
  CONSTRAINT land_title_area_chk CHECK (area_sqm IS NULL OR area_sqm > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_land_title_ref ON property.land_title (lower(title_ref));
CREATE INDEX IF NOT EXISTS ix_land_title_property ON property.land_title (property_id);

CREATE TABLE IF NOT EXISTS property.land_dealing (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealing_number     text NOT NULL UNIQUE,
  kind               text NOT NULL,
  title_id           uuid NOT NULL REFERENCES property.land_title(id),
  target_interest_id uuid,
  lodged_by_customer_id uuid REFERENCES property.customer(id),
  lodger_name        text NOT NULL,
  lodged_in_app      boolean NOT NULL DEFAULT false,
  parties            jsonb NOT NULL DEFAULT '{}'::jsonb,
  consideration      numeric(14,2),
  status             text NOT NULL DEFAULT 'lodged',
  requisition_note   text,
  decision_note      text,
  caveat_consent     boolean NOT NULL DEFAULT false,
  lodged_at          timestamptz NOT NULL DEFAULT now(),
  registered_at      timestamptz,
  decided_by         uuid,
  fee_invoice_id     uuid REFERENCES property.ar_invoice(id),
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT land_dealing_kind_chk CHECK (kind IN ('transfer','transmission','mortgage','discharge_of_mortgage','lease','surrender_of_lease',
    'caveat','withdrawal_of_caveat','easement','covenant','release_of_easement')),
  CONSTRAINT land_dealing_status_chk CHECK (status IN ('lodged','requisitioned','registered','rejected','withdrawn')),
  CONSTRAINT land_dealing_consideration_chk CHECK (consideration IS NULL OR consideration >= 0)
);
CREATE INDEX IF NOT EXISTS ix_land_dealing_title ON property.land_dealing (title_id, lodged_at);
CREATE INDEX IF NOT EXISTS ix_land_dealing_status ON property.land_dealing (status, lodged_at);

CREATE TABLE IF NOT EXISTS property.land_title_proprietor (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title_id         uuid NOT NULL REFERENCES property.land_title(id),
  customer_id      uuid REFERENCES property.customer(id),
  name             text NOT NULL,
  share_num        integer NOT NULL DEFAULT 1,
  share_den        integer NOT NULL DEFAULT 1,
  tenancy          text NOT NULL DEFAULT 'sole',
  from_dealing_id  uuid REFERENCES property.land_dealing(id),
  ended_dealing_id uuid REFERENCES property.land_dealing(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT land_title_proprietor_share_chk CHECK (share_num > 0 AND share_den > 0 AND share_num <= share_den),
  CONSTRAINT land_title_proprietor_tenancy_chk CHECK (tenancy IN ('sole','joint','common'))
);
CREATE INDEX IF NOT EXISTS ix_land_title_proprietor_title ON property.land_title_proprietor (title_id) WHERE ended_dealing_id IS NULL;
CREATE INDEX IF NOT EXISTS ix_land_title_proprietor_customer ON property.land_title_proprietor (customer_id) WHERE ended_dealing_id IS NULL;

CREATE TABLE IF NOT EXISTS property.land_title_interest (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title_id              uuid NOT NULL REFERENCES property.land_title(id),
  kind                  text NOT NULL,
  party_name            text NOT NULL,
  party_customer_id     uuid REFERENCES property.customer(id),
  details               text,
  term_to               date,
  registered_dealing_id uuid REFERENCES property.land_dealing(id),
  discharged_dealing_id uuid REFERENCES property.land_dealing(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT land_title_interest_kind_chk CHECK (kind IN ('mortgage','lease','caveat','easement','covenant'))
);
CREATE INDEX IF NOT EXISTS ix_land_title_interest_title ON property.land_title_interest (title_id) WHERE discharged_dealing_id IS NULL;
ALTER TABLE property.land_dealing DROP CONSTRAINT IF EXISTS land_dealing_target_fk;
ALTER TABLE property.land_dealing ADD CONSTRAINT land_dealing_target_fk FOREIGN KEY (target_interest_id) REFERENCES property.land_title_interest(id);

CREATE TABLE IF NOT EXISTS property.land_title_search (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  search_number      text NOT NULL UNIQUE,
  title_id           uuid REFERENCES property.land_title(id),
  title_ref_asked    text NOT NULL,
  requested_by_customer_id uuid REFERENCES property.customer(id),
  requester_name     text NOT NULL,
  purpose            text,
  requested_in_app   boolean NOT NULL DEFAULT false,
  status             text NOT NULL DEFAULT 'requested',
  decision_note      text,
  certificate        jsonb,
  issued_at          timestamptz,
  issued_by          uuid,
  fee_invoice_id     uuid REFERENCES property.ar_invoice(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT land_title_search_status_chk CHECK (status IN ('requested','issued','refused'))
);

CREATE TABLE IF NOT EXISTS property.land_title_fee (
  kind          text PRIMARY KEY,
  label         text NOT NULL,
  amount        numeric(12,2),
  taxable       boolean NOT NULL DEFAULT false,
  confirmed_at  timestamptz,
  confirmed_by  uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT land_title_fee_amount_chk CHECK (amount IS NULL OR amount >= 0)
);
INSERT INTO property.land_title_fee (kind, label) VALUES
  ('transfer','Transfer'), ('transmission','Transmission'), ('mortgage','Mortgage'), ('discharge_of_mortgage','Discharge of mortgage'),
  ('lease','Lease'), ('surrender_of_lease','Surrender of lease'), ('caveat','Caveat'), ('withdrawal_of_caveat','Withdrawal of caveat'),
  ('easement','Easement'), ('covenant','Covenant'), ('release_of_easement','Release of easement'), ('search','Title search')
ON CONFLICT (kind) DO NOTHING;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['land_title','land_dealing','land_title_proprietor','land_title_interest','land_title_search','land_title_fee'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('LT_DEALING', 'Land title dealing number', 'D', 1, 6),
  ('LT_SEARCH', 'Land title search number', 'S', 1, 6)
ON CONFLICT (code) DO NOTHING;

-- Registering a dealing changes who owns land, so it is its own permission.
UPDATE platform.app_role SET permissions = array_append(permissions, 'councilsvc.register')
  WHERE code IN ('records_officer') AND NOT ('councilsvc.register' = ANY(permissions)) AND NOT ('*' = ANY(permissions));

-- The generic "Land title dealing or title search" service is replaced by the
-- register: switched off and taken out of the app, nothing deleted.
UPDATE property.csvc_type SET is_active = false, resident_online = false, updated_at = now()
 WHERE code = 'NIRC-LANDTITLE' AND (is_active OR resident_online);
