/* =============================================================================
 * 0449 SAML 2.0 SINGLE SIGN ON (CRM-16)
 *
 * An alternative to OpenID Connect for a council whose identity provider
 * speaks SAML (ADFS, Okta, Ping, Shibboleth, Entra ID's SAML apps). The same
 * rules decide who gets in: an account already linked, or a first link by
 * email when the council allows it, or provisioning when switched on; and
 * the same group to role mapping as Entra groups (platform.sso_group_role).
 *
 *   saml_config     the identity provider's entity id, sign-in address and
 *                   signing certificate (public, so not a secret), this
 *                   service's own entity id and assertion address, and which
 *                   attributes carry the email, name and groups
 *   saml_request    each sign-in started here, so a response is accepted only
 *                   in reply to one (InResponseTo), and only once; it then
 *                   holds a short single-use code the browser trades for a
 *                   session, so no session token ever travels in an address
 *   saml_assertion_seen  assertion ids already used, until they expire, so a
 *                   captured response cannot be replayed
 * ===========================================================================*/
CREATE TABLE IF NOT EXISTS platform.saml_config (
  id                 smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled            boolean NOT NULL DEFAULT false,
  provider_name      text NOT NULL DEFAULT 'SAML single sign-on',
  idp_entity_id      text,
  idp_sso_url        text,
  idp_certificate    text,
  idp_certificate_2  text,
  sp_entity_id       text,
  acs_url            text,
  app_url            text,
  email_attribute    text NOT NULL DEFAULT 'email',
  name_attribute     text NOT NULL DEFAULT 'displayName',
  groups_attribute   text NOT NULL DEFAULT 'groups',
  allow_sha1         boolean NOT NULL DEFAULT false,
  clock_skew_s       int NOT NULL DEFAULT 120 CHECK (clock_skew_s BETWEEN 0 AND 600),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid
);
INSERT INTO platform.saml_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS platform.saml_request (
  id               text PRIMARY KEY,
  created_at       timestamptz NOT NULL DEFAULT now(),
  ip               text,
  consumed_at      timestamptz,
  handoff_hash     text UNIQUE,
  handoff_expires  timestamptz,
  identity         jsonb,
  handed_off_at    timestamptz
);
CREATE INDEX IF NOT EXISTS idx_saml_request_created ON platform.saml_request (created_at);

CREATE TABLE IF NOT EXISTS platform.saml_assertion_seen (
  assertion_id text PRIMARY KEY,
  expires_at   timestamptz NOT NULL
);

DROP TRIGGER IF EXISTS trg_audit_saml_config ON platform.saml_config;
CREATE TRIGGER trg_audit_saml_config AFTER INSERT OR UPDATE OR DELETE ON platform.saml_config
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');
