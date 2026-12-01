import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { assertConfiguredUrl } from '../common/http-client';
import { secrets } from './secret-store';
import { IDP_CLIENT_SECRET } from './idp-secret';
import { OidcService } from './oidc.service';
import { SamlService } from './saml.service';
import { AuthPolicyService } from './auth-policy.service';
import { certificateKey } from './saml-xml';

/* =============================================================================
 * SEVERAL IDENTITY PROVIDERS, AND SIGN-IN THAT STARTS WITH THE EMAIL ADDRESS
 * (NF08 and NF09, build 45; migration 0507)
 *
 * NF08. Beside the original single sign-on configuration (OpenID Connect in
 * platform.sso_config and SAML in platform.saml_config, both unchanged), a
 * council can add any number of providers of either protocol: two Entra ID
 * tenants, Entra ID and Okta, a partner's SAML service. Each has its own
 * button on the sign-in screen, its own group claim and group-to-role
 * mappings, and its own account rules. Whichever provider a person comes
 * through, the session is the one session every sign-in makes.
 *
 * NF09. The sign-in screen can ask for the email address first. The address
 * is matched, in order, against: a provider listing its domain; the provider
 * the account last signed in with; and otherwise the council's policy, which
 * either offers the local password (with the provider buttons beside it) or,
 * where single sign-on is required, the choice of providers. The answer never
 * says whether an account exists unless an account's own provider is what it
 * names, which is the point of the feature and is written down here.
 * ===========================================================================*/

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const t = (v: any, n = 500) => { const s = String(v ?? '').trim(); return s ? s.slice(0, n) : null; };
const domains = (v: any) => (Array.isArray(v) ? v : String(v || '').split(/[\s,]+/)).map((d: any) => String(d).trim().toLowerCase().replace(/^@/, '')).filter((d: string) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)).slice(0, 50);
export type ProviderButton = { id: string; protocol: 'oidc' | 'saml'; label: string };

@Injectable()
export class IdentityProvidersService {
  constructor(private readonly tenant: TenantService, private readonly oidc: OidcService, private readonly saml: SamlService, private readonly policy: AuthPolicyService) {}

  // ---- Administration ----------------------------------------------------------
  async list(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT * FROM platform.identity_provider ORDER BY sort_order, name`);
    const [p] = await this.tenant.query<any>(council, `SELECT hrd_domains FROM platform.sso_config WHERE id=1`).catch(() => [] as any[]);
    const [s] = await this.tenant.query<any>(council, `SELECT hrd_domains FROM platform.saml_config WHERE id=1`).catch(() => [] as any[]);
    return {
      primary: { oidcDomains: p?.hrd_domains || [], samlDomains: s?.hrd_domains || [] },
      providers: rows.map((r) => ({
        id: r.id, code: r.code, name: r.name, protocol: r.protocol, enabled: r.enabled, buttonLabel: r.button_label, sortOrder: r.sort_order, hrdDomains: r.hrd_domains,
        issuer: r.issuer, discoveryUrl: r.discovery_url, clientId: r.client_id, clientSecretSet: !!r.client_secret, scopes: r.scopes, redirectUri: r.redirect_uri,
        idpEntityId: r.idp_entity_id, idpSsoUrl: r.idp_sso_url, idpCertificate: r.idp_certificate, idpCertificate2: r.idp_certificate_2, spEntityId: r.sp_entity_id,
        acsUrl: r.acs_url, appUrl: r.app_url, emailAttribute: r.email_attribute, nameAttribute: r.name_attribute, groupsAttribute: r.groups_attribute, allowSha1: r.allow_sha1,
        allowEmailMatch: r.allow_email_match, autoProvision: r.auto_provision, autoProvisionRoleId: r.auto_provision_role_id, allowedDomains: r.allowed_domains,
        groupSync: r.group_sync, groupClaim: r.group_claim, noGroupAction: r.no_group_action, endSession: r.end_session,
        ready: this.ready(r),
        metadataUrl: r.protocol === 'saml' ? `/api/auth/saml/metadata/${encodeURIComponent(council.toUpperCase())}/${r.id}` : null,
        acsPath: r.protocol === 'saml' ? `/api/auth/saml/acs/${encodeURIComponent(council.toUpperCase())}/${r.id}` : null,
      })),
    };
  }

  private ready(r: any) {
    if (!r?.enabled) return false;
    return r.protocol === 'oidc' ? !!(r.issuer && r.client_id && r.redirect_uri) : !!(r.idp_entity_id && r.idp_sso_url && r.idp_certificate && r.sp_entity_id && r.acs_url);
  }

  async save(council: string, user: string | null, dto: any) {
    const protocol = dto?.protocol === 'saml' ? 'saml' : dto?.protocol === 'oidc' ? 'oidc' : null;
    if (!dto?.id && !protocol) throw new BadRequestException('Choose OpenID Connect or SAML.');
    const name = t(dto?.name, 120); if (!name) throw new BadRequestException('Give the provider a name, such as "Contractors (Okta)".');
    const code = String(dto?.code || name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
    if (code.length < 2) throw new BadRequestException('Give the provider a short code.');
    for (const [k, label] of [['discoveryUrl', 'discovery'], ['idpSsoUrl', 'identity provider sign-in'], ['acsUrl', 'assertion consumer'], ['appUrl', 'staff app'], ['redirectUri', 'redirect']] as const) {
      if (dto?.[k]) await assertConfiguredUrl(String(dto[k]), label, { requireHttps: true, when: 'saving' });
    }
    for (const k of ['idpCertificate', 'idpCertificate2']) {
      if (dto?.[k]) { try { certificateKey(String(dto[k])); } catch { throw new BadRequestException('The identity provider certificate could not be read. Paste the X.509 certificate.'); } }
    }
    const roleId = UUID.test(String(dto?.autoProvisionRoleId || '')) ? dto.autoProvisionRoleId : null;
    const vals: any = {
      name, button_label: t(dto?.buttonLabel, 80), enabled: dto?.enabled === true, sort_order: Number.isInteger(Number(dto?.sortOrder)) ? Number(dto.sortOrder) : 100,
      hrd_domains: domains(dto?.hrdDomains), issuer: t(dto?.issuer), discovery_url: t(dto?.discoveryUrl), client_id: t(dto?.clientId), scopes: t(dto?.scopes) || 'openid profile email',
      redirect_uri: t(dto?.redirectUri), idp_entity_id: t(dto?.idpEntityId), idp_sso_url: t(dto?.idpSsoUrl), idp_certificate: t(dto?.idpCertificate, 20000), idp_certificate_2: t(dto?.idpCertificate2, 20000),
      sp_entity_id: t(dto?.spEntityId), acs_url: t(dto?.acsUrl), app_url: t(dto?.appUrl), email_attribute: t(dto?.emailAttribute) || 'email', name_attribute: t(dto?.nameAttribute) || 'displayName',
      groups_attribute: t(dto?.groupsAttribute) || 'groups', allow_sha1: dto?.allowSha1 === true, allow_email_match: dto?.allowEmailMatch !== false, auto_provision: dto?.autoProvision === true,
      auto_provision_role_id: roleId, allowed_domains: domains(dto?.allowedDomains), group_sync: dto?.groupSync === true, group_claim: t(dto?.groupClaim) || 'groups',
      no_group_action: dto?.noGroupAction === 'keep' ? 'keep' : 'refuse', end_session: dto?.endSession !== false,
    };
    const cols = Object.keys(vals);
    const id = await this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        if (!UUID.test(String(dto.id))) throw new NotFoundException('That provider was not found.');
        const r = await c.query(`UPDATE platform.identity_provider SET ${cols.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now(), updated_by=$${cols.length + 2} WHERE id=$1 RETURNING id`,
          [dto.id, ...cols.map((k) => vals[k]), user]);
        if (!r.rowCount) throw new NotFoundException('That provider was not found.');
        return dto.id as string;
      }
      const dup = await c.query(`SELECT 1 FROM platform.identity_provider WHERE code=$1`, [code]);
      if (dup.rowCount) throw new BadRequestException(`There is already a provider with the code ${code}.`);
      const r = await c.query(`INSERT INTO platform.identity_provider (code, protocol, ${cols.join(', ')}, updated_by) VALUES ($1,$2,${cols.map((_, i) => `$${i + 3}`).join(', ')}, $${cols.length + 3}) RETURNING id`,
        [code, protocol, ...cols.map((k) => vals[k]), user]);
      return r.rows[0].id as string;
    });
    if (dto?.clientSecret) {
      const sealed = await secrets.seal(this.tenant, council, IDP_CLIENT_SECRET(council, id), String(dto.clientSecret).slice(0, 2000));
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE platform.identity_provider SET client_secret=$2 WHERE id=$1`, [id, sealed]));
    }
    this.oidc.invalidate(council, id);
    return { id };
  }

  async savePrimaryDomains(council: string, user: string | null, dto: any) {
    await this.tenant.withUser(council, user, async (c) => {
      if (dto?.oidcDomains !== undefined) await c.query(`UPDATE platform.sso_config SET hrd_domains=$1 WHERE id=1`, [domains(dto.oidcDomains)]);
      if (dto?.samlDomains !== undefined) await c.query(`UPDATE platform.saml_config SET hrd_domains=$1 WHERE id=1`, [domains(dto.samlDomains)]);
    });
    return this.list(council);
  }

  // ---- The sign-in screen --------------------------------------------------------
  /** Every button the sign-in screen offers: the original providers when set up, then the others. */
  async buttons(council: string): Promise<ProviderButton[]> {
    const out: ProviderButton[] = [];
    const o = await this.oidc.publicStatus(council).catch(() => ({ enabled: false } as any));
    if (o.enabled) out.push({ id: 'oidc', protocol: 'oidc', label: o.providerName || 'Single sign-on' });
    const s = await this.saml.publicStatus(council).catch(() => ({ enabled: false } as any));
    if (s.enabled) out.push({ id: 'saml', protocol: 'saml', label: s.providerName || 'SAML single sign-on' });
    const rows = await this.tenant.query<any>(council, `SELECT * FROM platform.identity_provider WHERE enabled ORDER BY sort_order, name`).catch(() => [] as any[]);
    for (const r of rows) if (this.ready(r)) out.push({ id: r.id, protocol: r.protocol, label: r.button_label || `Sign in with ${r.name}` });
    return out;
  }

  async publicStatus(council: string) {
    const providers = await this.buttons(council);
    const pol = await this.policy.get(council);
    return { providers, emailFirst: providers.length > 0, localAllowed: pol.localPasswordPolicy !== 'sso_only' };
  }

  /** NF09: where does this email address sign in? */
  async discover(council: string, emailIn: any) {
    const email = String(emailIn || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new BadRequestException('Enter your email address.');
    const domain = email.split('@')[1];
    const providers = await this.buttons(council);
    const pol = await this.policy.get(council);
    const byId = new Map(providers.map((p) => [p.id, p]));
    const rows = await this.tenant.query<any>(council, `SELECT id, hrd_domains FROM platform.identity_provider WHERE enabled`).catch(() => [] as any[]);
    for (const r of rows) if ((r.hrd_domains || []).includes(domain) && byId.has(r.id)) return { mode: 'redirect', provider: byId.get(r.id), why: 'domain' };
    const [p] = await this.tenant.query<any>(council, `SELECT hrd_domains FROM platform.sso_config WHERE id=1`).catch(() => [] as any[]);
    if ((p?.hrd_domains || []).includes(domain) && byId.has('oidc')) return { mode: 'redirect', provider: byId.get('oidc'), why: 'domain' };
    const [s] = await this.tenant.query<any>(council, `SELECT hrd_domains FROM platform.saml_config WHERE id=1`).catch(() => [] as any[]);
    if ((s?.hrd_domains || []).includes(domain) && byId.has('saml')) return { mode: 'redirect', provider: byId.get('saml'), why: 'domain' };
    const [u] = await this.tenant.query<any>(council, `SELECT last_provider, local_login_always_allowed AS "breakGlass" FROM platform.app_user WHERE lower(email)=$1 AND is_active AND NOT is_service_account LIMIT 2`, [email]);
    if (u?.last_provider && !u.breakGlass) {
      const key = String(u.last_provider).startsWith('idp:') ? String(u.last_provider).slice(4) : String(u.last_provider);
      if (byId.has(key)) return { mode: 'redirect', provider: byId.get(key) };
    }
    if (pol.localPasswordPolicy !== 'sso_only' || !providers.length) return { mode: 'local', providers };
    return { mode: 'choose', providers };
  }

  /** Begin a sign-in with any provider the screen offered. */
  async start(council: string, provider: string, ip?: string) {
    if (provider === 'oidc') return { kind: 'oidc', ...(await this.oidc.start(council, ip)) };
    if (provider === 'saml') return { kind: 'saml', ...(await this.saml.start(council, ip)) };
    if (!UUID.test(String(provider || ''))) throw new BadRequestException('Choose how to sign in.');
    const [r] = await this.tenant.query<any>(council, `SELECT * FROM platform.identity_provider WHERE id=$1`, [provider]);
    if (!r || !this.ready(r)) throw new BadRequestException('That way of signing in is not available.');
    if (r.protocol === 'oidc') return { kind: 'oidc', ...(await this.oidc.start(council, ip, r.id)) };
    return { kind: 'saml', ...(await this.saml.start(council, ip, r.id)) };
  }
}
