/* =============================================================================
 * SAML 2.0 SINGLE SIGN ON FOR STAFF (CRM-16)
 *
 *   start    makes an AuthnRequest (HTTP-Redirect binding, signed by nothing:
 *            the response is what is trusted, never the request) and remembers
 *            its id
 *   acs      the identity provider POSTs the response here (HTTP-POST binding).
 *            Every one of these must hold, or nobody signs in:
 *              - the XML parses with no DOCTYPE
 *              - exactly one Assertion, not encrypted
 *              - the Assertion, or the Response around it, carries a valid
 *                signature by the configured certificate, over exactly that
 *                element (signature wrapping is refused, see saml-xml.ts)
 *              - the Status is Success, the Issuer is the configured provider
 *              - the Destination and the bearer Recipient are this service's
 *                assertion address
 *              - InResponseTo names a sign-in started here, not yet used
 *              - now is inside NotBefore and NotOnOrAfter, with the skew allowed
 *              - the Audience is this service's entity id
 *              - the assertion id has not been seen before
 *            Then the same account rules as OpenID Connect choose the staff
 *            account, and the same group to role mapping applies.
 *   complete the browser is sent back to the staff app with a one-minute,
 *            single-use code in the address fragment, and trades it here for
 *            the ordinary sign-in answer (which still asks for the second
 *            factor when the policy says so)
 * ===========================================================================*/
import { BadRequestException, ForbiddenException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { TenantService } from '../database/tenant.service';
import { OidcService, SsoIdentity } from './oidc.service';
import { GroupRolesService } from './group-roles.service';
import { assertConfiguredUrl } from '../common/http-client';
import { attr, certificateKey, descendants, kid, kids, NS_SAML, NS_SAMLP, parseXml, textOf, verifySignedElement, XElement, XmlError } from './saml-xml';

const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const REQUEST_TTL_MIN = 10;
const HANDOFF_S = 60;

@Injectable()
export class SamlService {
  private readonly log = new Logger('Saml');
  constructor(private readonly tenant: TenantService, private readonly oidc: OidcService, private readonly groupRoles: GroupRolesService) {}

  /* NF08 (build 45): an additional SAML identity provider has the same columns
     in platform.identity_provider; without `providerId` the original is meant. */
  private async cfg(council: string, providerId?: string | null) {
    if (providerId) {
      const r = (await this.tenant.query<any>(council, `SELECT *, coalesce(button_label, name) AS provider_name FROM platform.identity_provider WHERE id=$1 AND protocol='saml'`, [providerId]))[0];
      return r || null;
    }
    return (await this.tenant.query<any>(council, `SELECT * FROM platform.saml_config WHERE id=1`))[0] || null;
  }
  private ready(c: any) { return !!(c?.enabled && c.idp_entity_id && c.idp_sso_url && c.idp_certificate && c.sp_entity_id && c.acs_url); }

  async publicStatus(council: string) {
    const c = await this.cfg(council).catch(() => null);
    return this.ready(c) ? { enabled: true, providerName: c.provider_name } : { enabled: false };
  }

  // ---------------------------------------------------------------------------
  //  Administration
  // ---------------------------------------------------------------------------
  async adminConfig(council: string) {
    const c = await this.cfg(council);
    let cert: any = null;
    for (const pem of [c?.idp_certificate, c?.idp_certificate_2]) {
      if (!pem) continue;
      try { const k = certificateKey(pem); cert = cert || []; cert.push({ subject: k.cert.subject, validTo: k.cert.validTo, fingerprint256: k.cert.fingerprint256 }); }
      catch { cert = cert || []; cert.push({ error: 'This certificate could not be read.' }); }
    }
    return {
      enabled: !!c?.enabled, ready: this.ready(c), providerName: c?.provider_name, idpEntityId: c?.idp_entity_id, idpSsoUrl: c?.idp_sso_url,
      idpCertificate: c?.idp_certificate, idpCertificate2: c?.idp_certificate_2, spEntityId: c?.sp_entity_id, acsUrl: c?.acs_url, appUrl: c?.app_url,
      emailAttribute: c?.email_attribute, nameAttribute: c?.name_attribute, groupsAttribute: c?.groups_attribute, allowSha1: !!c?.allow_sha1,
      clockSkewS: c?.clock_skew_s, certificates: cert || [], metadataUrl: `/api/auth/saml/metadata/${encodeURIComponent(council.toUpperCase())}`,
    };
  }

  async saveConfig(council: string, user: string | null, dto: any) {
    for (const [k, label] of [['idpSsoUrl', 'identity provider sign-in'], ['acsUrl', 'assertion consumer'], ['appUrl', 'staff app']] as const) {
      if (dto?.[k]) await assertConfiguredUrl(String(dto[k]), label, { requireHttps: true, when: 'saving' });
    }
    for (const k of ['idpCertificate', 'idpCertificate2']) {
      if (dto?.[k]) { try { certificateKey(String(dto[k])); } catch { throw new BadRequestException('The identity provider certificate could not be read. Paste the X.509 certificate, with or without its BEGIN and END lines.'); } }
    }
    const t = (v: any) => (v === undefined ? null : String(v).trim());
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE platform.saml_config SET enabled=COALESCE($1,enabled), provider_name=COALESCE(NULLIF($2,''),provider_name), idp_entity_id=COALESCE($3,idp_entity_id),
         idp_sso_url=COALESCE($4,idp_sso_url), idp_certificate=COALESCE($5,idp_certificate), idp_certificate_2=CASE WHEN $6::text IS NULL THEN idp_certificate_2 ELSE NULLIF($6,'') END,
         sp_entity_id=COALESCE($7,sp_entity_id), acs_url=COALESCE($8,acs_url), app_url=COALESCE($9,app_url),
         email_attribute=COALESCE(NULLIF($10,''),email_attribute), name_attribute=COALESCE(NULLIF($11,''),name_attribute), groups_attribute=COALESCE(NULLIF($12,''),groups_attribute),
         allow_sha1=COALESCE($13,allow_sha1), clock_skew_s=COALESCE($14,clock_skew_s), updated_at=now(), updated_by=$15 WHERE id=1`,
      [typeof dto?.enabled === 'boolean' ? dto.enabled : null, t(dto?.providerName), t(dto?.idpEntityId), t(dto?.idpSsoUrl), t(dto?.idpCertificate), t(dto?.idpCertificate2),
       t(dto?.spEntityId), t(dto?.acsUrl), t(dto?.appUrl), t(dto?.emailAttribute), t(dto?.nameAttribute), t(dto?.groupsAttribute),
       typeof dto?.allowSha1 === 'boolean' ? dto.allowSha1 : null, dto?.clockSkewS != null ? Math.max(0, Math.min(600, Math.round(Number(dto.clockSkewS) || 0))) : null, user]));
    return this.adminConfig(council);
  }

  /** This service's metadata, for the identity provider's administrator. */
  async metadata(council: string, providerId?: string | null) {
    const c = await this.cfg(council, providerId);
    if (!c?.sp_entity_id || !c?.acs_url) throw new BadRequestException('Set this service\'s entity id and assertion address first.');
    return `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${esc(c.sp_entity_id)}">
  <md:SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${esc(c.acs_url)}" index="0" isDefault="true"/>
  </md:SPSSODescriptor>
</md:EntityDescriptor>`;
  }

  // ---------------------------------------------------------------------------
  //  Sign in
  // ---------------------------------------------------------------------------
  async start(council: string, ip?: string, providerId?: string | null) {
    const c = await this.cfg(council, providerId);
    if (!this.ready(c)) throw new BadRequestException('SAML single sign-on is not set up for this council.');
    const id = '_' + randomBytes(20).toString('hex');
    await this.tenant.query(council, `DELETE FROM platform.saml_request WHERE created_at < now() - interval '1 day'`).catch(() => {});
    await this.tenant.query(council, `DELETE FROM platform.saml_assertion_seen WHERE expires_at < now()`).catch(() => {});
    await this.tenant.query(council, `INSERT INTO platform.saml_request (id, ip, provider_id) VALUES ($1,$2,$3)`, [id, ip || null, providerId || null]);
    const xml = `<samlp:AuthnRequest xmlns:samlp="${NS_SAMLP}" xmlns:saml="${NS_SAML}" ID="${id}" Version="2.0" IssueInstant="${new Date().toISOString()}"`
      + ` Destination="${esc(c.idp_sso_url)}" AssertionConsumerServiceURL="${esc(c.acs_url)}" ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST">`
      + `<saml:Issuer>${esc(c.sp_entity_id)}</saml:Issuer><samlp:NameIDPolicy AllowCreate="true" Format="urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified"/></samlp:AuthnRequest>`;
    const q = new URLSearchParams({ SAMLRequest: deflateRawSync(Buffer.from(xml, 'utf8')).toString('base64'), RelayState: council.toUpperCase() });
    return { redirectUrl: `${c.idp_sso_url}${c.idp_sso_url.includes('?') ? '&' : '?'}${q.toString()}`, requestId: id };
  }

  /** Check a response; return who it is. Throws with the reason otherwise. */
  async verifyResponse(council: string, samlResponse: string, providerId?: string | null): Promise<{ claims: Record<string, any>; requestId: string; assertionId: string; notOnOrAfter: Date }> {
    const c = await this.cfg(council, providerId);
    if (!this.ready(c)) throw new BadRequestException('SAML single sign-on is not set up for this council.');
    let xml: string;
    try { xml = Buffer.from(String(samlResponse || '').replace(/\s+/g, ''), 'base64').toString('utf8'); } catch { throw new UnauthorizedException('The sign-in response could not be read.'); }
    if (!xml.trim().startsWith('<')) throw new UnauthorizedException('The sign-in response could not be read.');
    const fail = (why: string): never => { throw new UnauthorizedException(`The sign-in response was refused: ${why}`); };
    let root: XElement;
    try { root = parseXml(xml); } catch (e: any) { return fail(e?.message || 'not valid XML.'); }
    if (root.ns !== NS_SAMLP || root.local !== 'Response') fail('it is not a SAML Response.');
    if (descendants(root, NS_SAML, 'EncryptedAssertion').length) fail('encrypted assertions are not supported; ask the identity provider to sign the assertion instead.');
    const assertions = descendants(root, NS_SAML, 'Assertion');
    if (assertions.length !== 1) fail(`it must hold exactly one assertion, and holds ${assertions.length}.`);
    const a = assertions[0];
    if (a.parent !== root) fail('the assertion is not where a SAML response puts it.');
    const keys = [c.idp_certificate, c.idp_certificate_2].filter(Boolean).map((p: string) => certificateKey(p));
    const opts = { allowSha1: !!c.allow_sha1 };
    let signed = false;
    try {
      if (kids(a, 'http://www.w3.org/2000/09/xmldsig#', 'Signature').length) { verifySignedElement(root, a, keys, opts); signed = true; }
      if (kids(root, 'http://www.w3.org/2000/09/xmldsig#', 'Signature').length) { verifySignedElement(root, root, keys, opts); signed = true; }
    } catch (e: any) { fail(e instanceof XmlError ? e.message : 'the signature could not be checked.'); }
    if (!signed) fail('neither the response nor the assertion is signed.');

    const status = attr(kid(kid(root, NS_SAMLP, 'Status') || root, NS_SAMLP, 'StatusCode') || root, 'Value');
    if (status !== 'urn:oasis:names:tc:SAML:2.0:status:Success') fail(`the identity provider said ${status || 'no status'}.`);
    const dest = attr(root, 'Destination');
    if (dest && dest !== c.acs_url) fail('it was addressed to a different service.');
    const issuer = textOf(kid(a, NS_SAML, 'Issuer')).trim();
    if (issuer !== c.idp_entity_id) fail('it was issued by a different identity provider.');
    const rIssuer = kid(root, NS_SAML, 'Issuer');
    if (rIssuer && textOf(rIssuer).trim() !== c.idp_entity_id) fail('it was issued by a different identity provider.');

    const skew = Number(c.clock_skew_s ?? 120) * 1000;
    const now = Date.now();
    const time = (v: string | null) => (v ? Date.parse(v) : NaN);
    const subject = kid(a, NS_SAML, 'Subject');
    const nameId = textOf(subject ? kid(subject, NS_SAML, 'NameID') : null).trim();
    if (!nameId) fail('it does not name the person.');
    const bearer = (subject ? kids(subject, NS_SAML, 'SubjectConfirmation') : []).filter((x) => attr(x, 'Method') === 'urn:oasis:names:tc:SAML:2.0:cm:bearer');
    if (!bearer.length) fail('it has no bearer confirmation.');
    const scd = kid(bearer[0], NS_SAML, 'SubjectConfirmationData');
    if (!scd) fail('it has no confirmation data.');
    if (attr(scd!, 'Recipient') !== c.acs_url) fail('it was meant for a different address.');
    const scdNoa = time(attr(scd!, 'NotOnOrAfter'));
    if (!Number.isFinite(scdNoa) || now - skew >= scdNoa) fail('it has expired.');
    const inResponseTo = attr(scd!, 'InResponseTo') || attr(root, 'InResponseTo');
    if (!inResponseTo) fail('it was not sent in reply to a sign-in started here.');
    const cond = kid(a, NS_SAML, 'Conditions');
    if (!cond) fail('it has no conditions.');
    const nb = time(attr(cond!, 'NotBefore')); const noa = time(attr(cond!, 'NotOnOrAfter'));
    if (Number.isFinite(nb) && now + skew < nb) fail('it is not valid yet; check the clocks.');
    if (Number.isFinite(noa) && now - skew >= noa) fail('it has expired.');
    const audiences = descendants(cond!, NS_SAML, 'Audience').map((x) => textOf(x).trim());
    if (!audiences.includes(c.sp_entity_id)) fail('it was meant for a different service.');
    const assertionId = attr(a, 'ID') || '';

    const attrs: Record<string, string[]> = {};
    const stmt = kid(a, NS_SAML, 'AttributeStatement');
    for (const at of stmt ? kids(stmt, NS_SAML, 'Attribute') : []) {
      const vals = kids(at, NS_SAML, 'AttributeValue').map((v) => textOf(v).trim()).filter(Boolean);
      for (const n of [attr(at, 'Name'), attr(at, 'FriendlyName')]) if (n) attrs[n] = [...(attrs[n] || []), ...vals];
    }
    const pick = (name: string, ...fallbacks: string[]) => {
      for (const n of [name, ...fallbacks]) { const v = attrs[n]; if (v?.length) return v; }
      return [] as string[];
    };
    const email = pick(c.email_attribute, 'email', 'mail', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress')[0]
      || (/@/.test(nameId) ? nameId : null);
    const name = pick(c.name_attribute, 'displayName', 'name', 'http://schemas.microsoft.com/identity/claims/displayname')[0] || null;
    const groups = pick(c.groups_attribute, 'groups', 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups', 'Role');
    return {
      claims: { iss: c.idp_entity_id, sub: nameId, email: email || undefined, email_verified: !!email, name: name || undefined, groups, amr: ['saml'] },
      requestId: inResponseTo!, assertionId, notOnOrAfter: new Date(Math.max(scdNoa, Number.isFinite(noa) ? noa : 0)),
    };
  }

  /** The identity provider's POST. Returns the page that sends the browser
   *  back to the staff app with the single-use code. */
  async acs(council: string, samlResponse: string, providerId?: string | null): Promise<{ html: string; ok: boolean }> {
    const c = await this.cfg(council, providerId);
    try {
      const v = await this.verifyResponse(council, samlResponse, providerId);
      // The sign-in must have been started for this same provider.
      const used = await this.tenant.query<any>(council,
        `UPDATE platform.saml_request SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL AND created_at > now() - make_interval(mins => $2)
            AND provider_id IS NOT DISTINCT FROM $3::uuid RETURNING id`,
        [v.requestId, REQUEST_TTL_MIN, providerId || null]);
      if (!used.length) throw new UnauthorizedException('The sign-in response was refused: it does not answer a sign-in started here, or was already used.');
      const seen = await this.tenant.query<any>(council,
        `INSERT INTO platform.saml_assertion_seen (assertion_id, expires_at) VALUES ($1, $2) ON CONFLICT (assertion_id) DO NOTHING RETURNING assertion_id`,
        [v.assertionId || v.requestId, v.notOnOrAfter]);
      if (!seen.length) throw new UnauthorizedException('The sign-in response was refused: it has been used before.');
      const groupRole = await this.groupRoles.checkBeforeSignIn(council, v.claims, providerId);
      const base = await this.oidc.config(council);
      const acct = providerId ? { ...base, allowEmailMatch: c.allow_email_match !== false, autoProvision: !!c.auto_provision, autoProvisionRoleId: c.auto_provision_role_id, allowedDomains: c.allowed_domains || [] } : base;
      const identity: SsoIdentity = await this.oidc.resolveUser(council, { ...acct, providerName: c?.provider_name || 'SAML single sign-on' }, v.claims);
      if (groupRole) await this.groupRoles.apply(council, identity.userId, groupRole, identity.userId, 'sso');
      await this.oidc.noteProvider(council, identity.userId, providerId ? `idp:${providerId}` : 'saml');
      const code = randomBytes(24).toString('base64url');
      await this.tenant.query(council,
        `UPDATE platform.saml_request SET handoff_hash=$2, handoff_expires=now() + make_interval(secs => $3), identity=$4 WHERE id=$1`,
        [v.requestId, sha(code), HANDOFF_S, JSON.stringify(identity)]);
      const target = `${String(c?.app_url || '/').replace(/#.*$/, '')}#saml=${encodeURIComponent(code)}&council=${encodeURIComponent(council.toUpperCase())}`;
      return { ok: true, html: this.page('Signing you in', `<p>Signing you in to iConciergeCRM.</p><p><a id="go" href="${esc(target)}">Continue</a></p><script>location.replace(document.getElementById('go').href)</script>`) };
    } catch (e: any) {
      const msg = e instanceof UnauthorizedException || e instanceof ForbiddenException || e instanceof BadRequestException ? e.message : 'The sign-in could not be completed.';
      if (!(e instanceof UnauthorizedException || e instanceof ForbiddenException || e instanceof BadRequestException)) this.log.warn(`SAML sign-in failed for ${council}: ${e?.message || e}`);
      const back = c?.app_url ? `<p><a href="${esc(c.app_url)}">Back to the sign-in page</a></p>` : '';
      return { ok: false, html: this.page('Sign-in refused', `<p>${esc(msg)}</p>${back}`) };
    }
  }

  /** The browser trades its single-use code for who it is. */
  async complete(council: string, code: string): Promise<SsoIdentity> {
    if (!code || String(code).length > 100) throw new UnauthorizedException('That sign-in has expired. Please sign in again.');
    const rows = await this.tenant.query<any>(council,
      `UPDATE platform.saml_request SET handed_off_at=now(), handoff_hash=NULL
        WHERE handoff_hash=$1 AND handed_off_at IS NULL AND handoff_expires > now() RETURNING identity`, [sha(String(code))]);
    if (!rows.length) throw new UnauthorizedException('That sign-in has expired. Please sign in again.');
    return rows[0].identity as SsoIdentity;
  }

  private page(title: string, inner: string) {
    return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">
<title>${esc(title)}</title><style>body{font-family:Arial,sans-serif;max-width:520px;margin:40px auto;padding:0 16px;color:#222;background:#fff}</style></head><body><h1 style="font-size:20px">${esc(title)}</h1>${inner}</body></html>`;
  }
}
