import { Body, Controller, Get, Header, Post, Param, Req, Res, NotFoundException } from '@nestjs/common';
import { SamlService } from '../identity/saml.service';
import { IdentityProvidersService } from '../identity/identity-providers.service';
import { TenantService } from '../database/tenant.service';
import { Council } from '../common/council.decorator';
import { AuthService } from './auth.service';
import { Public, RequirePermission, CurrentUser } from './auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { OidcService } from '../identity/oidc.service';
import { AuthPolicyService } from '../identity/auth-policy.service';

/**
 * Staff single sign-on (OpenID Connect).
 *
 * Three public routes — the sign-in screen has to be able to ask whether SSO is
 * offered, start a flow, and finish one, all before anybody is authenticated.
 * They are rate-limited per IP for the same reason /api/auth/login is: they are
 * unauthenticated, and `start` writes a row and `callback` makes an outbound
 * request to the provider, so an unthrottled loop is both a database and an
 * egress amplifier. The limits are generous enough to be invisible to a council
 * where 400 people sign in between 8:30 and 9:00.
 */
const SSO_RATE = { limit: Number(process.env.AUTH_SSO_RATE_LIMIT ?? 60), windowMs: 60_000, scope: 'ip' as const };

@Controller('api/auth/sso')
export class SsoController {
  constructor(
    private readonly auth: AuthService,
    private readonly oidc: OidcService,
  ) {}

  /**
   * Does this council offer single sign-on, and what should the button say?
   *
   * THIS IS THE DEGRADATION CONTRACT. With nothing configured it answers
   * `{ enabled: false }` and the sign-in screen renders exactly as it does
   * today — no button, no extra request on submit, no behaviour change of any
   * kind. It is deliberately public and deliberately says nothing else: an
   * anonymous caller learns a boolean and a label, not an issuer or a client id.
   */
  @Public() @Get('status')
  status(@Council() c: string) { return this.oidc.publicStatus(c); }

  /**
   * Begin a sign-in. Returns the provider's authorize URL plus the single-use
   * `state` and the `browserToken` that binds the flow to this tab (see
   * OidcService.start). The browser navigates to authorizeUrl itself; the API
   * never issues an HTTP redirect, so there is no redirect chain to get wrong.
   */
  @Public() @RateLimit(SSO_RATE) @Post('start')
  start(@Council() c: string, @Req() req: any) {
    return this.oidc.start(c, req.ip);
  }

  /**
   * Finish a sign-in. The web app posts back the `code` and `state` it was
   * redirected with, plus the `browserToken` it kept in sessionStorage.
   *
   * On success this returns exactly what POST /api/auth/login returns — a
   * session token and a user — or, where a second factor is still owed, the
   * same `{ mfaRequired, mfaToken }` challenge a password sign-in produces. One
   * shape for both paths means the sign-in screen has one code path for "you
   * are in" and one for "one more step", regardless of how the first factor was
   * proved.
   */
  @Public() @RateLimit(SSO_RATE) @Post('callback')
  async callback(@Council() c: string, @Body() b: any, @Req() req: any) {
    const identity = await this.oidc.complete(c, {
      code: b?.code, state: b?.state, browserToken: b?.browserToken, ip: req.ip,
    });
    return this.auth.loginWithSso(c, identity, req.headers['user-agent']);
  }

  /**
   * The provider's end-session URL, for the browser to visit AFTER it has
   * already signed out locally.
   *
   * Note the shape: this is a separate GET the web app makes on its way out, not
   * something bolted onto POST /api/auth/logout. The local session is destroyed
   * by logout unconditionally and never waits on the provider — sign-out must
   * not be able to fail because a remote service is down. This just tells the
   * browser where to go next so the provider's own cookie does not silently sign
   * the next person at a shared counter PC in as the previous one.
   */
  @Get('end-session')
  endSession(@Council() c: string) {
    return this.oidc.endSessionUrl(c).then((url) => ({ url }));
  }
}

/**
 * Administration → System Users → Single Sign-On. Everything here is
 * `admin.config`, alongside the rest of the system configuration, rather than
 * `admin.users`: this decides WHO MAY SIGN IN AT ALL, which is a bigger lever
 * than adding a person to a role.
 */
@Controller('api/admin/sso')
export class SsoAdminController {
  constructor(
    private readonly oidc: OidcService,
    private readonly policy: AuthPolicyService,
  ) {}

  @Get('config') @RequirePermission('admin.config')
  config(@Council() c: string) { return this.oidc.adminConfig(c); }

  @Post('config') @RequirePermission('admin.config')
  save(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.oidc.saveConfig(c, u?.id || null, b); }

  /** Reach the provider and report what was found, before switching sign-in
   *  over to it. The difference between finding a typo now and finding it on
   *  Monday morning when nobody can sign in. */
  @Post('test') @RequirePermission('admin.config')
  test(@Council() c: string) { return this.oidc.test(c); }

  @Get('policy') @RequirePermission('admin.config')
  getPolicy(@Council() c: string) { return this.policy.get(c); }

  @Post('policy') @RequirePermission('admin.config')
  savePolicy(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.policy.save(c, u?.id || null, b); }

  /** Break a federated link so an account can be re-linked, or so somebody whose
   *  provider account was deleted can be given a local password again. */
  @Post('unlink/:id') @RequirePermission('admin.users')
  unlink(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.oidc.unlink(c, u?.id || null, id); }
}

/**
 * SAML 2.0 sign-in (CRM-16). Public by nature: the identity provider's signed
 * response is the credential, checked in SamlService. The assertion address
 * carries the council in its path, because a browser form post from the
 * identity provider carries no council header.
 */
@Controller('api/auth/saml')
export class SamlController {
  constructor(private readonly auth: AuthService, private readonly saml: SamlService, private readonly tenant: TenantService) {}

  private councilFrom(code: string) {
    const c = this.tenant.councils().find((x) => x.toUpperCase() === String(code || '').toUpperCase());
    if (!c) throw new NotFoundException('Unknown council');
    return c;
  }

  @Public() @Get('status')
  status(@Council() c: string) { return this.saml.publicStatus(c); }

  @Public() @RateLimit(SSO_RATE) @Post('start')
  start(@Council() c: string, @Req() req: any) { return this.saml.start(c, req.ip); }

  @Public() @Get('metadata/:council') @Header('Content-Type', 'application/samlmetadata+xml; charset=utf-8')
  metadata(@Param('council') code: string) { return this.saml.metadata(this.councilFrom(code)); }

  /* NF08 (build 45): an additional SAML provider has its own metadata and assertion address. */
  @Public() @Get('metadata/:council/:provider') @Header('Content-Type', 'application/samlmetadata+xml; charset=utf-8')
  providerMetadata(@Param('council') code: string, @Param('provider') p: string) { return this.saml.metadata(this.councilFrom(code), uuidOr404(p)); }

  @Public() @RateLimit(SSO_RATE) @Post('acs/:council/:provider') @Header('Cache-Control', 'no-store')
  async providerAcs(@Param('council') code: string, @Param('provider') p: string, @Body() b: any, @Res() res: any) {
    const out = await this.saml.acs(this.councilFrom(code), b?.SAMLResponse, uuidOr404(p));
    res.status(out.ok ? 200 : 401).type('html').send(out.html);
  }

  @Public() @RateLimit(SSO_RATE) @Post('acs/:council') @Header('Cache-Control', 'no-store')
  async acs(@Param('council') code: string, @Body() b: any, @Res() res: any) {
    const out = await this.saml.acs(this.councilFrom(code), b?.SAMLResponse);
    res.status(out.ok ? 200 : 401).type('html').send(out.html);
  }

  @Public() @RateLimit(SSO_RATE) @Post('complete')
  async complete(@Council() c: string, @Body() b: any, @Req() req: any) {
    const identity = await this.saml.complete(c, b?.code);
    return this.auth.loginWithSso(c, identity, req.headers['user-agent']);
  }
}

@Controller('api/admin/saml')
export class SamlAdminController {
  constructor(private readonly saml: SamlService) {}
  @Get('config') @RequirePermission('admin.config')
  config(@Council() c: string) { return this.saml.adminConfig(c); }
  @Post('config') @RequirePermission('admin.config')
  save(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.saml.saveConfig(c, u?.id || null, b); }
}

const uuidOr404 = (v: string) => { if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''))) throw new NotFoundException('Unknown identity provider'); return v; };

/**
 * NF08 and NF09 (build 45): every identity provider's button, the email first
 * sign-in that sends a person to theirs, and starting a sign-in with any of
 * them. Public, like the sign-in screen it serves; it says which providers
 * exist and, for an email address, where it signs in, and nothing else.
 */
@Controller('api/auth/idp')
export class IdentityProvidersController {
  constructor(private readonly idp: IdentityProvidersService) {}
  @Public() @Get('status') status(@Council() c: string) { return this.idp.publicStatus(c); }
  @Public() @RateLimit({ limit: 20, windowMs: 60_000 }) @Post('discover') discover(@Council() c: string, @Body() b: any) { return this.idp.discover(c, b?.email); }
  @Public() @RateLimit(SSO_RATE) @Post('start') start(@Council() c: string, @Body() b: any, @Req() req: any) { return this.idp.start(c, String(b?.provider || ''), req.ip); }
}

/** Administration of the additional identity providers. admin.config, like the original. */
@Controller('api/admin/idp')
export class IdentityProvidersAdminController {
  constructor(private readonly idp: IdentityProvidersService) {}
  @Get() @RequirePermission('admin.config') list(@Council() c: string) { return this.idp.list(c); }
  @Post() @RequirePermission('admin.config') save(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.idp.save(c, u?.id || null, b || {}); }
  @Post('primary-domains') @RequirePermission('admin.config') primary(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.idp.savePrimaryDomains(c, u?.id || null, b || {}); }
}
