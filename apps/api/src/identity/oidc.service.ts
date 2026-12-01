import { Injectable, Logger, BadRequestException, UnauthorizedException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { SECRET, secrets } from './secret-store';
import { TtlCache } from '../common/ttl-cache';
import { fetchWithTimeout } from '../common/http-client';
import { Jwk, IdTokenError, verifyIdToken } from './jwt-verify';
import { GroupRolesService } from './group-roles.service';
import { IDP_CLIENT_SECRET } from './idp-secret';

/* =============================================================================
 * Staff single sign-on — OpenID Connect Authorization Code flow with PKCE.
 *
 * SHAPE OF THE FLOW (and why the redirect target is the WEB APP, not the API)
 *   1. The browser asks the API to start a sign-in. The API mints state, nonce
 *      and a PKCE verifier, stores them in platform.sso_auth_request, and
 *      returns the provider's authorize URL plus a one-time `browserToken`.
 *   2. The browser goes to the provider and comes back to the STAFF WEB APP's
 *      address with ?code=&state=.
 *   3. The web app posts code + state + browserToken to the API, which exchanges
 *      the code, verifies the ID token itself, and returns an ordinary LGERP
 *      session token — the same one /api/auth/login returns.
 *
 * Putting the redirect on the web app rather than the API means the redirect URI
 * a council registers with Entra ID is the address their staff already type,
 * there is no cross-origin redirect chain to debug, and the API never has to
 * serve HTML or set a cookie. The trade is that the authorization code is
 * briefly in the browser's URL bar — which is exactly what PKCE exists to make
 * harmless, and the code is single-use and dies in seconds.
 *
 * EVERYTHING HERE IS INERT WHEN sso_config.enabled IS FALSE, which is the
 * default. No network call is ever made, no table is read on the login path,
 * and the sign-in screen renders exactly as it does today.
 * ===========================================================================*/

/** How long a started sign-in may take to come back. Ten minutes is generous
 *  for "click the button, get an MFA push on your phone, approve it"; longer
 *  just widens the window in which a captured state value is worth anything. */
const AUTH_REQUEST_TTL_MINUTES = 10;

/** Discovery/JWKS cache TTL. Short enough that a provider change is picked up
 *  the same morning, long enough that a busy sign-in hour is not 400 metadata
 *  fetches. Key rotation is handled by the forced refresh below, not by this. */
const METADATA_TTL_MS = Number(process.env.SSO_METADATA_TTL_MS ?? 10 * 60_000);

/** A forced JWKS refresh (unknown `kid`) is rate-limited so an attacker cannot
 *  turn "present a token with a random kid" into an outbound-request amplifier
 *  against the provider — which would get the council's IP throttled by Entra. */
const JWKS_REFRESH_MIN_INTERVAL_MS = 60_000;

/** Every outbound call has a ceiling. A sign-in that hangs for 30 seconds is
 *  indistinguishable from a broken one to the person waiting, and it holds a
 *  Node handle the whole time. */
const OUTBOUND_TIMEOUT_MS = Number(process.env.SSO_TIMEOUT_MS ?? 8_000);

export interface SsoConfig {
  enabled: boolean;
  providerName: string;
  issuer: string | null;
  discoveryUrl: string | null;
  clientId: string | null;
  clientSecret: string | null;
  scopes: string;
  redirectUri: string | null;
  allowEmailMatch: boolean;
  autoProvision: boolean;
  autoProvisionRoleId: string | null;
  allowedDomains: string[];
  endSession: boolean;
}

export interface ProviderMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
  [k: string]: unknown;
}

/** What a completed, verified round trip tells us about the person. */
export interface SsoIdentity {
  userId: string;
  subject: string;
  issuer: string;
  email: string | null;
  displayName: string | null;
  /** Authentication methods the provider says it used, if any. */
  amr: string[];
  acr: string | null;
  /** True when this sign-in created the account. */
  provisioned: boolean;
  /** True when this sign-in bound the federated identity for the first time. */
  linked: boolean;
}

@Injectable()
export class OidcService {
  private readonly log = new Logger('OidcService');

  /** council -> parsed config. Tiny TTL: this is read on the sign-in screen. */
  private readonly configCache = new TtlCache<SsoConfig>(64);
  private readonly metadataCache = new TtlCache<ProviderMetadata>(64);
  private readonly jwksCache = new TtlCache<Jwk[]>(64);
  private lastJwksRefresh = new Map<string, number>();

  /**
   * Provider reachability, per council. This is not telemetry — it is what
   * decides whether a "single sign-on only" policy is currently being enforced.
   * See `providerReachable`.
   */
  private lastSuccessMs = new Map<string, number>();
  private lastFailureMs = new Map<string, number>();
  private lastFailureMessage = new Map<string, string>();

  constructor(private readonly tenant: TenantService, private readonly groupRoles: GroupRolesService) {}

  private key(council: string) { return council.toUpperCase(); }

  // ---- Configuration --------------------------------------------------------

  /* NF08 (build 45): any number of identity providers beside the original
     one. `providerId` names a row of platform.identity_provider; without it,
     the original configuration (platform.sso_config) is meant, exactly as
     before. Caches are keyed by council and provider. */
  private pk(council: string, providerId?: string | null) { return providerId ? `${this.key(council)}:${providerId}` : this.key(council); }

  private async providerConfig(council: string, providerId: string): Promise<SsoConfig> {
    const ck = this.pk(council, providerId);
    const cached = this.configCache.get(ck);
    if (cached) return cached;
    const r = (await this.tenant.query<any>(council,
      `SELECT * FROM platform.identity_provider WHERE id=$1 AND protocol='oidc'`, [providerId]))[0];
    if (!r) throw new BadRequestException('That identity provider is not set up.');
    const cfg: SsoConfig = {
      enabled: !!r.enabled, providerName: r.button_label || r.name, issuer: r.issuer, discoveryUrl: r.discovery_url, clientId: r.client_id, clientSecret: null,
      scopes: r.scopes || 'openid profile email', redirectUri: r.redirect_uri, allowEmailMatch: r.allow_email_match !== false, autoProvision: !!r.auto_provision,
      autoProvisionRoleId: r.auto_provision_role_id, allowedDomains: r.allowed_domains || [], endSession: r.end_session !== false,
    };
    if (!cfg.issuer || !cfg.clientId || !cfg.redirectUri) cfg.enabled = false;
    cfg.clientSecret = await secrets.readOrNull(this.tenant, council, IDP_CLIENT_SECRET(council, providerId), r.client_secret ?? null);
    this.configCache.set(ck, cfg, 15_000);
    return cfg;
  }

  async config(council: string, providerId?: string | null): Promise<SsoConfig> {
    if (providerId) return this.providerConfig(council, providerId);
    const cached = this.configCache.get(this.key(council));
    if (cached) return cached;
    const row = (await this.tenant.query<any>(council,
      `SELECT enabled, provider_name AS "providerName", issuer, discovery_url AS "discoveryUrl",
              client_id AS "clientId", client_secret AS "clientSecret", scopes, redirect_uri AS "redirectUri",
              allow_email_match AS "allowEmailMatch", auto_provision AS "autoProvision",
              auto_provision_role_id AS "autoProvisionRoleId", allowed_domains AS "allowedDomains",
              end_session AS "endSession"
         FROM platform.sso_config WHERE id=1`))[0];
    const cfg: SsoConfig = row
      ? { ...row, allowedDomains: row.allowedDomains || [], scopes: row.scopes || 'openid profile email' }
      : {
          enabled: false, providerName: 'Single sign-on', issuer: null, discoveryUrl: null, clientId: null,
          clientSecret: null, scopes: 'openid profile email', redirectUri: null, allowEmailMatch: true,
          autoProvision: false, autoProvisionRoleId: null, allowedDomains: [], endSession: true,
        };
    // A row can be `enabled` while still half-filled in (somebody ticked the box
    // and saved before pasting the client id). Treat that as not-configured so
    // the sign-in screen degrades to today's behaviour instead of offering a
    // button that always fails.
    if (!cfg.issuer || !cfg.clientId || !cfg.redirectUri) cfg.enabled = false;
    /*
     * The client secret is stored encrypted; this is the only place it is turned
     * back into a usable string, and it happens after the row is loaded so the
     * cached object holds the plaintext exactly as it always did (in memory, in
     * one process, for fifteen seconds).
     *
     * `readOrNull` rather than `read`: a secret that cannot be decrypted is
     * treated as ABSENT, and absent is a state this feature already has a
     * correct behaviour for. With PKCE an app registration may legitimately be a
     * public client with no secret at all, so sign-in either keeps working or
     * fails at the token endpoint with the provider's own `invalid_client`,
     * which is the clearest possible diagnosis. Refusing to start, or throwing
     * on the sign-in path, would take a council's whole staff offline over a
     * lost keyring file. `GET /api/admin/secrets` names it explicitly.
     */
    cfg.clientSecret = await secrets.readOrNull(this.tenant, council, SECRET.ssoClientSecret(council), row?.clientSecret ?? null);
    this.configCache.set(this.key(council), cfg, 15_000);
    return cfg;
  }

  /** Drop cached configuration after an administrator saves. */
  invalidate(council: string, providerId?: string | null): void {
    const k = this.pk(council, providerId);
    this.configCache.delete(k);
    this.metadataCache.delete(k);
    this.jwksCache.delete(k);
  }

  /** What the sign-in screen needs to know. Safe to serve unauthenticated: it is
   *  a button label and a boolean, nothing about the provider's configuration. */
  async publicStatus(council: string): Promise<{ enabled: boolean; providerName?: string }> {
    const cfg = await this.config(council).catch(() => null);
    if (!cfg?.enabled) return { enabled: false };
    return { enabled: true, providerName: cfg.providerName };
  }

  // ---- Discovery, JWKS and key rotation -------------------------------------

  /**
   * A council's server needs outbound HTTPS to the identity provider. That is
   * fine for a council on Entra ID and impossible for an air-gapped one — the
   * same trade as push notifications. What must not happen is a sign-in that
   * HANGS: every fetch has a timeout, and every failure is turned into a message
   * that names the provider and says it could not be reached.
   */
  private async fetchJson<T>(url: string, what: string, council: string): Promise<T> {
    this.assertSafeUrl(url);
    try {
      const res = await fetchWithTimeout(url, { timeoutMs: OUTBOUND_TIMEOUT_MS, headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      this.lastSuccessMs.set(this.key(council), Date.now());
      return json as T;
    } catch (e: any) {
      const detail = e?.name === 'AbortError' ? 'timed out' : (e?.message || 'failed');
      this.lastFailureMs.set(this.key(council), Date.now());
      this.lastFailureMessage.set(this.key(council), `${what}: ${detail}`);
      this.log.warn(`SSO ${what} failed for ${council}: ${detail} (${url})`);
      throw new ServiceUnavailableException(
        `Could not reach the identity provider (${what} ${detail}). Sign in with your LGERP password, or ask IT to check the server's internet access to the provider.`);
    }
  }

  /**
   * The issuer/discovery/JWKS URLs are set by a system administrator, not by an
   * arbitrary staff-supplied string, and an on-premise ADFS or Keycloak lives on
   * a private address — so the SSRF guard used for user-supplied URLs
   * (`assertPublicUrl`) would break the legitimate case and is deliberately not
   * used here. What IS enforced: https, unless the host is loopback, which is
   * only ever a developer or the in-process mock provider in db/authtest.js.
   */
  private assertSafeUrl(url: string): void {
    let u: URL;
    try { u = new URL(url); } catch { throw new BadRequestException('The identity provider address is not a valid URL.'); }
    const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1' || u.hostname === '[::1]';
    if (u.protocol !== 'https:' && !loopback) {
      throw new BadRequestException('The identity provider must be reached over HTTPS.');
    }
  }

  private discoveryUrl(cfg: SsoConfig): string {
    if (cfg.discoveryUrl) return cfg.discoveryUrl;
    return `${String(cfg.issuer).replace(/\/+$/, '')}/.well-known/openid-configuration`;
  }

  async metadata(council: string, force = false, providerId?: string | null): Promise<ProviderMetadata> {
    const cfg = await this.config(council, providerId);
    if (!cfg.enabled) throw new BadRequestException('Single sign-on is not configured.');
    const k = this.pk(council, providerId);
    if (!force) { const hit = this.metadataCache.get(k); if (hit) return hit; }
    const doc = await this.fetchJson<ProviderMetadata>(this.discoveryUrl(cfg), 'provider metadata', council);
    // Provider mix-up defence (RFC 8252 / OAuth security BCP): the metadata
    // document must claim the issuer we were configured for. Without this check
    // a compromised or mistyped discovery URL could point the whole flow at
    // another provider while every later `iss` check still passed, because the
    // expected issuer would have come from the same attacker-controlled document.
    if (!doc?.issuer || doc.issuer !== cfg.issuer) {
      throw new BadRequestException(`The identity provider's metadata is for a different issuer (${doc?.issuer ?? 'none'}) than the one configured (${cfg.issuer}).`);
    }
    for (const req of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
      if (!doc[req]) throw new BadRequestException(`The identity provider's metadata is missing ${req}.`);
    }
    this.metadataCache.set(k, doc, METADATA_TTL_MS);
    return doc;
  }

  async jwks(council: string, force = false, providerId?: string | null): Promise<Jwk[]> {
    const k = this.pk(council, providerId);
    if (!force) { const hit = this.jwksCache.get(k); if (hit) return hit; }
    const meta = await this.metadata(council, force, providerId);
    const doc = await this.fetchJson<{ keys?: Jwk[] }>(meta.jwks_uri, 'provider signing keys', council);
    const keys = Array.isArray(doc?.keys) ? doc.keys : [];
    if (!keys.length) throw new BadRequestException('The identity provider published no signing keys.');
    this.jwksCache.set(k, keys, METADATA_TTL_MS);
    return keys;
  }

  /**
   * Verify an ID token, refreshing the key set once if the `kid` is unknown.
   *
   * THIS IS THE KEY-ROTATION PATH AND IT IS THE ONE THAT BITES.
   * Providers rotate signing keys on their own schedule and without notice. A
   * verifier that caches a JWKS for ten minutes and fails closed on an unknown
   * kid does not fail for one person — it fails for EVERY sign-in at once, for
   * as long as the cache lives, with "signature is not valid" in a log nobody is
   * reading. So an unknown kid is treated as "my key set is stale", not as
   * "this token is forged": refresh once (rate-limited), retry, and only then
   * refuse. A genuinely forged token still fails, because the refreshed set will
   * not contain the attacker's key either.
   */
  private async verifyIdTokenWithRotation(council: string, idToken: string, audience: string, issuer: string, nonce: string, providerId?: string | null): Promise<Record<string, any>> {
    const attempt = async (force: boolean) => verifyIdToken(idToken, {
      jwks: await this.jwks(council, force, providerId), issuer, audience, nonce,
    });
    try {
      return await attempt(false);
    } catch (e: any) {
      if (!(e instanceof IdTokenError) || e.reason !== 'unknown_kid') throw e;
      const k = this.pk(council, providerId);
      const last = this.lastJwksRefresh.get(k) ?? 0;
      if (Date.now() - last < JWKS_REFRESH_MIN_INTERVAL_MS) throw e;
      this.lastJwksRefresh.set(k, Date.now());
      this.log.log(`SSO signing key not in the cached set for ${council} — refreshing (provider key rotation).`);
      return await attempt(true);
    }
  }

  // ---- Reachability, and what it means for a "SSO only" policy --------------

  /**
   * Is the identity provider currently usable?
   *
   * This is consulted by AuthService before it refuses a local password under a
   * 'sso_only' policy. If the provider cannot be reached, the policy is
   * suspended rather than enforced — the reasoning is written out in migration
   * 0191 and in AuthService.assertLocalPasswordAllowed, but in short: an expired
   * certificate or a firewall change locking every administrator out of the
   * council's ERP permanently is a worse outcome, and a far likelier one, than
   * an attacker who both holds a valid local password and can take Entra ID down.
   *
   * A recent SUCCESS counts without a network call (that is the common case: a
   * council where SSO is working signs somebody in every few minutes). Only when
   * there has been no recent success does this actually probe, and the probe
   * bypasses the metadata cache so it measures the provider, not our memory.
   */
  async providerReachable(council: string, graceMinutes: number): Promise<boolean> {
    const k = this.key(council);
    const lastOk = this.lastSuccessMs.get(k) ?? 0;
    // graceMinutes = 0 means "never trust a remembered success" — always probe.
    if (graceMinutes > 0 && Date.now() - lastOk < graceMinutes * 60_000) return true;
    try { await this.metadata(council, true); return true; } catch { return false; }
  }

  /** Diagnostics for the Administration screen — never for an anonymous caller. */
  health(council: string) {
    const k = this.key(council);
    return {
      lastSuccessAt: this.lastSuccessMs.get(k) ? new Date(this.lastSuccessMs.get(k)!).toISOString() : null,
      lastFailureAt: this.lastFailureMs.get(k) ? new Date(this.lastFailureMs.get(k)!).toISOString() : null,
      lastFailure: this.lastFailureMessage.get(k) ?? null,
    };
  }

  // ---- Starting a sign-in ---------------------------------------------------

  private b64url(b: Buffer) { return b.toString('base64url'); }
  private sha256hex(s: string) { return createHash('sha256').update(s).digest('hex'); }

  /**
   * Begin an authorization code + PKCE flow.
   *
   * state, nonce and the PKCE verifier are stored in platform.sso_auth_request —
   * a table, not a process-local map, because behind a load balancer the
   * redirect back very often lands on a different instance (see the migration's
   * note). Each row:
   *   * expires after AUTH_REQUEST_TTL_MINUTES;
   *   * is single-use — consumed atomically in `complete`;
   *   * is bound to the browser that started the flow by `browser_token_hash`.
   *     The plaintext token is returned here and only here; the web app keeps it
   *     in sessionStorage (per tab, never sent to the provider) and must present
   *     it on the callback. A state value on its own is therefore useless to
   *     anybody who intercepts it.
   */
  async start(council: string, ip?: string, providerId?: string | null): Promise<{ authorizeUrl: string; state: string; browserToken: string }> {
    const cfg = await this.config(council, providerId);
    if (!cfg.enabled) throw new BadRequestException('Single sign-on is not configured for this council.');
    const meta = await this.metadata(council, false, providerId);

    const state = this.b64url(randomBytes(32));
    const nonce = this.b64url(randomBytes(32));
    const browserToken = this.b64url(randomBytes(32));
    // RFC 7636: a 43-character verifier (32 random bytes, base64url) is the
    // recommended size; S256 is mandatory-to-support and the only method offered
    // here, because `plain` provides no protection at all.
    const codeVerifier = this.b64url(randomBytes(32));
    const codeChallenge = this.b64url(createHash('sha256').update(codeVerifier).digest());

    // Opportunistic cleanup — this table would otherwise accumulate one dead row
    // per abandoned sign-in forever, and it has no other sweeper.
    await this.tenant.query(council, `DELETE FROM platform.sso_auth_request WHERE expires_at < now() - interval '1 hour'`).catch(() => {});

    await this.tenant.query(council,
      `INSERT INTO platform.sso_auth_request (state, nonce, code_verifier, browser_token_hash, redirect_uri, issuer, expires_at, ip, provider_id)
       VALUES ($1,$2,$3,$4,$5,$6, now() + ($7 || ' minutes')::interval, $8, $9)`,
      [state, nonce, codeVerifier, this.sha256hex(browserToken), cfg.redirectUri, cfg.issuer, String(AUTH_REQUEST_TTL_MINUTES), ip || null, providerId || null]);

    const params = new URLSearchParams({
      client_id: String(cfg.clientId),
      response_type: 'code',
      redirect_uri: String(cfg.redirectUri),
      scope: cfg.scopes,
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      // Entra ID returns the email claim reliably only when asked for a form
      // post or when the app registration includes the optional claim; asking
      // for `response_mode=query` keeps the code in the query string, which is
      // what the web app's callback reads.
      response_mode: 'query',
    });
    return { authorizeUrl: `${meta.authorization_endpoint}?${params.toString()}`, state, browserToken };
  }

  // ---- Completing a sign-in -------------------------------------------------

  /**
   * Exchange the code, verify the ID token, and resolve it to an LGERP user.
   *
   * Throws (never returns a partial result) on any failure. The caller mints the
   * session; this service deliberately does not, so that session creation stays
   * in one place — AuthService — for both password and federated sign-in.
   */
  async complete(council: string, args: { code: string; state: string; browserToken: string; ip?: string }): Promise<SsoIdentity> {
    if (!args.code || !args.state) throw new BadRequestException('The sign-in response from the provider was incomplete.');

    // Consume the state row ATOMICALLY. The UPDATE ... WHERE consumed_at IS NULL
    // is the single-use guarantee: two simultaneous callbacks with the same
    // state produce exactly one winner, with no read-then-write race.
    const reqRow = (await this.tenant.query<any>(council,
      `UPDATE platform.sso_auth_request
          SET consumed_at = now()
        WHERE state = $1 AND consumed_at IS NULL AND expires_at > now()
        RETURNING nonce, code_verifier, browser_token_hash AS "browserTokenHash", redirect_uri AS "redirectUri", issuer, provider_id AS "providerId"`,
      [args.state]))[0];
    if (!reqRow) {
      // Distinguish "already used / expired" from "never issued": the first is a
      // person pressing back, the second is somebody making state values up.
      const known = (await this.tenant.query<any>(council, `SELECT consumed_at FROM platform.sso_auth_request WHERE state=$1`, [args.state]))[0];
      if (known) throw new UnauthorizedException('That sign-in link has already been used or has expired. Please sign in again.');
      throw new UnauthorizedException('This sign-in could not be matched to a request from this browser. Please sign in again.');
    }

    // Browser binding. Compared as hex hashes; a mismatch means the callback is
    // being completed by something other than the tab that started it.
    if (!args.browserToken || this.sha256hex(args.browserToken) !== reqRow.browserTokenHash) {
      throw new UnauthorizedException('This sign-in was started in a different browser or tab. Please sign in again from this window.');
    }

    // The provider this sign-in was started with (NF08), read from the request row, never from the browser.
    const providerId: string | null = reqRow.providerId || null;
    const cfg = await this.config(council, providerId);
    if (!cfg.enabled) throw new BadRequestException('Single sign-on is not configured for this council.');
    const meta = await this.metadata(council, false, providerId);
    const tokenRes = await this.exchangeCode(council, cfg, meta, args.code, reqRow.code_verifier, reqRow.redirectUri);
    if (!tokenRes.id_token) throw new UnauthorizedException('The identity provider did not return an identity token.');

    let claims: Record<string, any>;
    try {
      claims = await this.verifyIdTokenWithRotation(council, tokenRes.id_token, String(cfg.clientId), String(cfg.issuer), reqRow.nonce, providerId);
    } catch (e: any) {
      if (e instanceof IdTokenError) {
        this.log.warn(`SSO ID token rejected for ${council}: ${e.reason} — ${e.message}`);
        throw new UnauthorizedException(e.message);
      }
      throw e;
    }

    // The state row has done its job; the nonce inside it must not be reusable.
    await this.tenant.query(council, `DELETE FROM platform.sso_auth_request WHERE state=$1`, [args.state]).catch(() => {});

    // WF-H8: with roles following Entra groups, the groups are checked before
    // any account is linked or created, and the role applied after.
    const groupRole = await this.groupRoles.checkBeforeSignIn(council, claims, providerId);
    const identity = await this.resolveUser(council, cfg, claims);
    if (groupRole) await this.groupRoles.apply(council, identity.userId, groupRole, identity.userId, 'sso');
    await this.noteProvider(council, identity.userId, providerId ? `idp:${providerId}` : 'oidc');
    return identity;
  }

  private async exchangeCode(council: string, cfg: SsoConfig, meta: ProviderMetadata, code: string, verifier: string, redirectUri: string): Promise<any> {
    this.assertSafeUrl(meta.token_endpoint);
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: String(cfg.clientId),
      code_verifier: verifier,
    });
    // A secret is optional: with PKCE the app registration can be a public
    // client, and a secret we do not have to store is a secret that cannot leak.
    if (cfg.clientSecret) body.set('client_secret', cfg.clientSecret);

    let res: Response;
    try {
      res = await fetchWithTimeout(meta.token_endpoint, {
        method: 'POST',
        timeoutMs: OUTBOUND_TIMEOUT_MS,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: body.toString(),
      });
    } catch (e: any) {
      this.lastFailureMs.set(this.key(council), Date.now());
      this.lastFailureMessage.set(this.key(council), `token exchange: ${e?.name === 'AbortError' ? 'timed out' : e?.message}`);
      throw new ServiceUnavailableException('Could not reach the identity provider to complete sign-in. Please try again, or sign in with your LGERP password.');
    }
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* handled below */ }
    if (!res.ok) {
      // The provider's own error code is the single most useful thing in a
      // misconfiguration ("invalid_client", "redirect_uri_mismatch"), so it is
      // surfaced. It contains no secret — it is about OUR app registration.
      const detail = json?.error_description || json?.error || `HTTP ${res.status}`;
      this.log.warn(`SSO token exchange failed for ${council}: ${detail}`);
      throw new UnauthorizedException(`The identity provider refused the sign-in (${detail}).`);
    }
    this.lastSuccessMs.set(this.key(council), Date.now());
    if (!json) throw new UnauthorizedException('The identity provider returned an unreadable response.');
    return json;
  }

  // ---- Account linking: the security decision -------------------------------

  /**
   * Which LGERP user is this token about?
   *
   * THE RULES, AND WHY EACH ONE IS THERE
   *
   * 1. The identity is (issuer, sub) — never the email address. `sub` is
   *    immutable at the provider; an email address is not. When somebody
   *    changes their name at the council and their address changes with it,
   *    a subject-keyed link keeps working and a mailbox-keyed one silently
   *    creates a second account or, worse, matches somebody else later.
   *
   * 2. An email is used ONLY to make the FIRST link, and only when the provider
   *    says it verified it. `email_verified: false` must never match anything:
   *    at providers where a user can set their own email attribute, honouring an
   *    unverified claim means anyone in the tenant can type the chief financial
   *    officer's address and become them. This is the single most important line
   *    in the file.
   *
   * 3. The email must match EXACTLY ONE active, non-service account, and that
   *    account must not already be linked to a different subject. An account
   *    already linked to somebody else is the "person left, their address was
   *    reassigned to their replacement" case — which is also indistinguishable
   *    from a takeover, so it is refused and an administrator has to unlink it
   *    deliberately.
   *
   * 4. Service accounts are never linkable. They exist to be non-interactive.
   *
   * 5. Provisioning is off by default, and when on, the default grant is NO
   *    ROLE. The convenient answer — "create them as Read Only" — is wrong here
   *    because read-only in this product means every resident's name, address,
   *    balance and hardship application, and everyone in a council's Entra
   *    tenant includes contractors, casuals and shared mailboxes.
   */
  /** Public so SAML sign-in (saml.service.ts) applies exactly the same account rules. */
  async resolveUser(council: string, cfg: SsoConfig, claims: Record<string, any>): Promise<SsoIdentity> {
    const issuer = String(claims.iss);
    const subject = String(claims.sub);
    const emailRaw = typeof claims.email === 'string' ? claims.email.trim() : (typeof claims.preferred_username === 'string' && claims.preferred_username.includes('@') ? claims.preferred_username.trim() : '');
    const email = emailRaw ? emailRaw.toLowerCase() : null;
    // Entra ID does not send `email_verified` for work accounts, because a work
    // account's address is assigned by the tenant administrator and cannot be
    // self-set — so absence is treated as verified ONLY when the claim came from
    // the tenant-controlled `preferred_username`/`upn` shape. Anything that
    // explicitly says false is false.
    const emailVerified = claims.email_verified === true
      || (claims.email_verified === undefined && (typeof claims.upn === 'string' || typeof claims.preferred_username === 'string'));
    const displayName = (typeof claims.name === 'string' && claims.name.trim())
      || [claims.given_name, claims.family_name].filter(Boolean).join(' ').trim()
      || email || subject;
    const amr = Array.isArray(claims.amr) ? claims.amr.map(String) : [];
    const acr = typeof claims.acr === 'string' ? claims.acr : null;

    // (1) Already linked? This is the steady state and the only path that does
    // not care about the email claim at all.
    const linked = (await this.tenant.query<any>(council,
      `SELECT id, is_active AS "isActive", is_service_account AS "svc"
         FROM platform.app_user WHERE external_idp=$1 AND external_subject=$2`, [issuer, subject]))[0];
    if (linked) {
      if (linked.svc) throw new ForbiddenException('That account cannot be used for interactive sign-in.');
      if (!linked.isActive) throw new UnauthorizedException('This account has been deactivated.');
      // Keep the display name and address current with the provider — this is
      // the "their email changed at the IdP" path, and it is a rename of an
      // existing link rather than a re-identification.
      await this.tenant.query(council,
        `UPDATE platform.app_user
            SET email = COALESCE(NULLIF($2,''), email),
                display_name = COALESCE(NULLIF($3,''), display_name),
                sso_last_login_at = now()
          WHERE id=$1
            AND NOT EXISTS (SELECT 1 FROM platform.app_user o WHERE o.id <> $1 AND lower(o.email) = lower($2))`,
        [linked.id, email || '', displayName || '']).catch(() => {});
      return { userId: linked.id, subject, issuer, email, displayName, amr, acr, provisioned: false, linked: false };
    }

    // (2) Domain allow-list, when configured. Applied before any match so a
    // guest account from another tenant never even reaches the lookup.
    if (cfg.allowedDomains.length) {
      const domain = email?.split('@')[1] || '';
      if (!domain || !cfg.allowedDomains.some((d) => d.toLowerCase().replace(/^@/, '') === domain)) {
        throw new ForbiddenException('Your account is not from a domain permitted to sign in to this system.');
      }
    }

    // (3) First-time link by verified email.
    if (cfg.allowEmailMatch && email && emailVerified) {
      const candidates = await this.tenant.query<any>(council,
        `SELECT id, external_idp AS "idp", external_subject AS "sub", is_active AS "isActive", is_service_account AS "svc"
           FROM platform.app_user WHERE lower(email) = $1`, [email]);
      const usable = candidates.filter((c) => !c.svc);
      if (usable.length > 1) {
        throw new ForbiddenException('More than one LGERP account uses that email address. An administrator must resolve this before you can sign in.');
      }
      if (usable.length === 1) {
        const u = usable[0];
        if (!u.isActive) throw new UnauthorizedException('This account has been deactivated.');
        if (u.idp || u.sub) {
          throw new ForbiddenException('That LGERP account is already linked to a different identity-provider account. An administrator must unlink it first.');
        }
        // The actor for the audit row is the person themselves: they authenticated
        // and this is a change to their own account.
        await this.tenant.withUser(council, u.id, (c) => c.query(
          `UPDATE platform.app_user
              SET external_idp=$2, external_subject=$3, sso_linked_at=now(), sso_last_login_at=now(),
                  display_name = COALESCE(NULLIF($4,''), display_name),
                  -- A federated sign-in proves identity through the provider, so
                  -- a forced LOCAL password change no longer gates this session.
                  -- Leaving it set would trap the person on a change-password
                  -- form for a password they will never type again.
                  must_change_password = false
            WHERE id=$1`, [u.id, issuer, subject, displayName || '']));
        await this.logEvent(council, u.id, 'sso_linked');
        return { userId: u.id, subject, issuer, email, displayName, amr, acr, provisioned: false, linked: true };
      }
    }

    // (4) Provisioning, if the council has asked for it.
    if (cfg.autoProvision) {
      if (!email) throw new ForbiddenException('The identity provider did not supply an email address, so an account cannot be created.');
      const username = email;   // stable, unique, and what the person will recognise
      const ins = (await this.tenant.withUser(council, null, async (c) => (await c.query(
        // password_hash stays NULL: a provisioned account has no local password
        // at all, so there is nothing to guess and nothing to reset. If the
        // council later needs local access for it, an administrator sets one.
        `INSERT INTO platform.app_user (username, email, display_name, role_id, is_active, must_change_password, external_idp, external_subject, sso_linked_at, sso_last_login_at)
         VALUES ($1,$2,$3,$4,true,false,$5,$6, now(), now()) RETURNING id`,
        [username, email, displayName || email, cfg.autoProvisionRoleId, issuer, subject])).rows))[0];
      await this.logEvent(council, ins.id, 'sso_provisioned');
      this.log.log(`SSO provisioned a new staff account for ${email} in ${council}${cfg.autoProvisionRoleId ? '' : ' with no role (no permissions until an administrator grants one)'}.`);
      return { userId: ins.id, subject, issuer, email, displayName, amr, acr, provisioned: true, linked: true };
    }

    // (5) Nothing matched. Say what has to happen, not "access denied".
    throw new ForbiddenException(
      `Your sign-in with ${cfg.providerName} succeeded, but there is no LGERP account for ${email || 'your account'}. Ask an administrator to create one with that email address, then sign in again.`);
  }

  /** Which provider an account last signed in with, for home realm discovery (NF09). Best effort. */
  async noteProvider(council: string, userId: string, provider: string): Promise<void> {
    await this.tenant.withUser(council, userId, (c) => c.query(`UPDATE platform.app_user SET last_provider=$2 WHERE id=$1 AND last_provider IS DISTINCT FROM $2`, [userId, provider])).catch(() => {});
  }

  /** Record an authentication event alongside password sign-ins. Best effort:
   *  nobody's sign-in should fail because the log could not be written. */
  async logEvent(council: string, userId: string | null, event: string, detail?: string): Promise<void> {
    await this.tenant.query(council,
      `INSERT INTO platform.login_event (user_id, login_name, full_name, event, user_agent)
       SELECT id, username, display_name, $2, $3 FROM platform.app_user WHERE id=$1`,
      [userId, event, detail || null]).catch(() => {});
  }

  // ---- Sign-out -------------------------------------------------------------

  /**
   * The provider's RP-initiated logout URL, if the council wants it.
   *
   * DECISION: the LOCAL session is always destroyed first and unconditionally,
   * and this URL is only ever OFFERED to the browser afterwards. The alternative
   * — redirect to the provider and end the local session when it redirects back
   * — means that if the provider is slow, unreachable, or the person closes the
   * tab mid-redirect, they are still signed in to LGERP. Sign-out must never
   * depend on a remote call.
   *
   * Why offer it at all: on a shared counter or depot PC the provider's own
   * session cookie outlives the LGERP one, so the next person clicking "Sign in
   * with Entra ID" is silently signed in as the previous person, having typed
   * nothing. That is the failure this prevents, and it is why the default is on.
   */
  async endSessionUrl(council: string, postLogoutRedirectUri?: string): Promise<string | null> {
    const cfg = await this.config(council).catch(() => null);
    if (!cfg?.enabled || !cfg.endSession) return null;
    const meta = await this.metadata(council).catch(() => null);
    if (!meta?.end_session_endpoint) return null;
    const params = new URLSearchParams();
    const redirect = postLogoutRedirectUri || cfg.redirectUri;
    if (redirect) params.set('post_logout_redirect_uri', redirect);
    if (cfg.clientId) params.set('client_id', cfg.clientId);
    const q = params.toString();
    return q ? `${meta.end_session_endpoint}?${q}` : meta.end_session_endpoint;
  }

  // ---- Administration -------------------------------------------------------

  /** Configuration for the Administration screen. The client secret is never
   *  returned — only whether one is set — for the same reason a password hash
   *  is not: a read endpoint must not be a way to exfiltrate a credential. */
  async adminConfig(council: string) {
    const row = (await this.tenant.query<any>(council,
      `SELECT enabled, provider_name AS "providerName", issuer, discovery_url AS "discoveryUrl",
              client_id AS "clientId", (client_secret IS NOT NULL AND client_secret <> '') AS "hasClientSecret",
              scopes, redirect_uri AS "redirectUri", allow_email_match AS "allowEmailMatch",
              auto_provision AS "autoProvision", auto_provision_role_id AS "autoProvisionRoleId",
              allowed_domains AS "allowedDomains", end_session AS "endSession",
              group_sync AS "groupSync", group_claim AS "groupClaim", no_group_action AS "noGroupAction",
              scim_enabled AS "scimEnabled", scim_token_hint AS "scimTokenHint", scim_token_at AS "scimTokenAt"
         FROM platform.sso_config WHERE id=1`))[0];
    return { ...row, councilCode: council, health: this.health(council) };
  }

  async saveConfig(council: string, actor: string | null, dto: any) {
    // Turning SSO on with half the fields blank produces a button that always
    // fails, so the check happens here rather than at sign-in time.
    if (dto?.enabled) {
      for (const [field, label] of [['issuer', 'Issuer URL'], ['clientId', 'Application (client) ID'], ['redirectUri', 'Redirect URI']] as const) {
        if (!String(dto[field] ?? '').trim()) throw new BadRequestException(`${label} is required to enable single sign-on.`);
      }
      this.assertSafeUrl(String(dto.issuer).trim());
    }
    /*
     * Encrypt BEFORE the statement, not inside it: PostgreSQL has no access to
     * the key, by design. The three-way CASE below is unchanged — '' still means
     * "leave the stored value alone" and '__clear__' still means "remove it" —
     * so a save from a screen that never sees the secret still cannot wipe it.
     */
    const rawSecret = String(dto?.clientSecret ?? '');
    const secretParam = rawSecret === '' || rawSecret === '__clear__'
      ? rawSecret
      : await secrets.seal(this.tenant, council, SECRET.ssoClientSecret(council), rawSecret);
    await this.tenant.withUser(council, actor, (c) => c.query(
      `UPDATE platform.sso_config
          SET enabled=$1, provider_name=COALESCE(NULLIF($2,''),'Single sign-on'), issuer=NULLIF($3,''),
              discovery_url=NULLIF($4,''), client_id=NULLIF($5,''),
              -- An empty secret means "leave it alone"; the literal string
              -- '__clear__' means "remove it". Without that distinction, saving
              -- the form after a read (which never returns the secret) would
              -- silently wipe it.
              client_secret = CASE WHEN $6 = '__clear__' THEN NULL WHEN $6 = '' THEN client_secret ELSE $6 END,
              scopes=COALESCE(NULLIF($7,''),'openid profile email'), redirect_uri=NULLIF($8,''),
              allow_email_match=$9, auto_provision=$10, auto_provision_role_id=$11,
              allowed_domains=$12, end_session=$13
        WHERE id=1`,
      [
        dto?.enabled === true, String(dto?.providerName ?? '').trim(), String(dto?.issuer ?? '').trim().replace(/\/+$/, ''),
        String(dto?.discoveryUrl ?? '').trim(), String(dto?.clientId ?? '').trim(), secretParam,
        String(dto?.scopes ?? '').trim(), String(dto?.redirectUri ?? '').trim(),
        dto?.allowEmailMatch !== false, dto?.autoProvision === true, dto?.autoProvisionRoleId || null,
        Array.isArray(dto?.allowedDomains) ? dto.allowedDomains.map((d: string) => String(d).trim().toLowerCase().replace(/^@/, '')).filter(Boolean) : [],
        dto?.endSession !== false,
      ]));
    // WF-H8: roles from Entra groups, and SCIM. Only touched when the screen sends them.
    if (dto && ('groupSync' in dto || 'noGroupAction' in dto || 'groupClaim' in dto || 'scimEnabled' in dto)) {
      const action = dto.noGroupAction === 'keep' ? 'keep' : 'refuse';
      const claim = String(dto.groupClaim ?? '').trim() || 'groups';
      if (!/^[A-Za-z0-9_.:/-]{1,100}$/.test(claim)) throw new BadRequestException('The group claim is the name of a claim in the token, such as groups or roles.');
      await this.tenant.withUser(council, actor, (c) => c.query(
        `UPDATE platform.sso_config SET group_sync=$1, no_group_action=$2, group_claim=$3, scim_enabled=$4 WHERE id=1`,
        [dto.groupSync === true, action, claim, dto.scimEnabled === true]));
    }
    this.invalidate(council);
    return this.adminConfig(council);
  }

  /** Break a federated link, so the account can be re-linked (or so somebody
   *  whose provider account was deleted can be given a local password again). */
  async unlink(council: string, actor: string | null, userId: string) {
    await this.tenant.withUser(council, actor, (c) => c.query(
      `UPDATE platform.app_user SET external_idp=NULL, external_subject=NULL, sso_linked_at=NULL WHERE id=$1`, [userId]));
    return { ok: true };
  }

  /**
   * Prove the configuration works BEFORE a council switches sign-in over to it.
   * Fetches the metadata and key set and reports what it found. This is the
   * difference between discovering a typo now and discovering it on Monday
   * morning when nobody can sign in.
   */
  async test(council: string) {
    const cfg = await this.config(council);
    if (!cfg.issuer || !cfg.clientId) return { ok: false, message: 'Set the issuer and client ID first.' };
    try {
      const meta = await this.metadata(council, true);
      const keys = await this.jwks(council, true);
      return {
        ok: true,
        message: `Reached ${cfg.providerName}. ${keys.length} signing key${keys.length === 1 ? '' : 's'} published.`,
        issuer: meta.issuer,
        authorizationEndpoint: meta.authorization_endpoint,
        tokenEndpoint: meta.token_endpoint,
        endSessionEndpoint: meta.end_session_endpoint ?? null,
        keyCount: keys.length,
      };
    } catch (e: any) {
      return { ok: false, message: e?.message || 'Could not reach the identity provider.' };
    }
  }
}
