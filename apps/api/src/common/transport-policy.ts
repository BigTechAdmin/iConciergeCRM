import { readFileSync } from 'fs';

/* =============================================================================
 * transport-policy.ts: HOW THE API MAY BE REACHED (build 56, remediation plan
 * SEC-01, SEC-02, SEC-03, SEC-04 and SEC-05).
 *
 * Each rule here decides something at start-up or on every request, and each
 * one is written so a misconfiguration is LOUD rather than quietly insecure:
 *
 *   SEC-01  TLS.        Certificates named but unreadable stop the start, rather
 *                       than serving the sign-in page over plain HTTP. Plain HTTP
 *                       in production is allowed only behind a declared trusted
 *                       proxy (TRUST_PROXY), on a loopback-only bind (HOST), or
 *                       when explicitly allowed (ALLOW_PLAIN_HTTP); otherwise it
 *                       is reported as a fault, and LGERP_REQUIRE_TLS=true makes
 *                       it stop the start.
 *   SEC-02  CORS.       No more "any origin" when CORS_ORIGINS is unset. The
 *                       default allow-list is the API's own host and its sister
 *                       hosts (staff.x and api.x share x), and localhost outside
 *                       production. CORS_ORIGINS=* is the explicit old behaviour.
 *   SEC-03  Sessions.   The staff session can live in an HttpOnly cookie instead
 *                       of the browser's localStorage. See sessionCookie below.
 *   SEC-04  Secrets.    A production database password that is a well-known
 *                       default is reported as a fault, and LGERP_STRICT_SECRETS
 *                       =true makes it stop the start.
 *   SEC-05  Bodies.     A request with no session may not post a large body;
 *                       only the public resident paths that take a photo get more.
 *
 * Why most of these REPORT in production rather than refuse: this release goes
 * onto servers whose .env this code has never seen. A rule that refused to start
 * an already-working council server on the morning of an upgrade would be its
 * own outage. So each fault is on /ready, on the operations checks and in the
 * log in red, and each has a switch to make it fatal once the server is set up.
 * ===========================================================================*/

export type Fault = { code: string; severity: 'error' | 'warning'; message: string; fix: string };
const isTrue = (v: unknown) => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());

/* ---- SEC-01: TLS ------------------------------------------------------------ */
export type TlsDecision = { httpsOptions?: { cert: Buffer; key: Buffer }; fatal?: string; faults: Fault[] };
export function decideTls(env: NodeJS.ProcessEnv = process.env, production = false, read: (p: string) => Buffer = readFileSync): TlsDecision {
  const faults: Fault[] = [];
  const certPath = env.TLS_CERT, keyPath = env.TLS_KEY;
  if (certPath || keyPath) {
    if (!certPath || !keyPath) {
      return { faults, fatal: `Only one of TLS_CERT and TLS_KEY is set. Set both (the certificate and its private key), or neither. The API has not started rather than serve sign-in over plain HTTP.` };
    }
    try {
      return { httpsOptions: { cert: read(certPath), key: read(keyPath) }, faults };
    } catch (e: any) {
      if (isTrue(env.TLS_ALLOW_HTTP_FALLBACK)) {
        faults.push({ code: 'tls-unreadable', severity: 'error', message: `TLS_CERT/TLS_KEY could not be read (${e?.message || e}); serving plain HTTP because TLS_ALLOW_HTTP_FALLBACK is set.`, fix: 'Fix the certificate paths or permissions, then remove TLS_ALLOW_HTTP_FALLBACK.' });
        return { faults };
      }
      return { faults, fatal: `TLS_CERT/TLS_KEY were set but could not be read (${e?.message || e}). The API has not started rather than serve sign-in and session tokens over plain HTTP. Fix the paths or permissions, or remove both settings if this machine is only reached through a TLS proxy.` };
    }
  }
  if (production) {
    const host = String(env.HOST || '0.0.0.0');
    const loopback = host === '127.0.0.1' || host === '::1' || host === 'localhost';
    const behindProxy = !!env.TRUST_PROXY;
    if (!loopback && !behindProxy && !isTrue(env.ALLOW_PLAIN_HTTP)) {
      const msg = 'Production is serving plain HTTP on every network interface, with no TLS certificate and no trusted TLS proxy declared.';
      if (isTrue(env.LGERP_REQUIRE_TLS)) return { faults, fatal: `${msg} LGERP_REQUIRE_TLS is set, so the API has not started.` };
      faults.push({ code: 'plain-http', severity: 'error', message: msg, fix: 'Set TLS_CERT and TLS_KEY, or put the API behind the TLS proxy and set TRUST_PROXY (and HOST=127.0.0.1). Set ALLOW_PLAIN_HTTP=true only for a machine nobody else can reach.' });
    }
  }
  return { faults };
}

/* ---- SEC-02: CORS ----------------------------------------------------------- */
/** The parent domain two hosts share: staff.council.nsw.gov.au and
 *  api.council.nsw.gov.au both give council.nsw.gov.au. An IP address or a
 *  single-label host has no parent and only matches itself. */
export function siteOf(host: string): string {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (!h || /^[\d.]+$/.test(h) || h.includes(':') || !h.includes('.')) return h;
  const parts = h.split('.');
  /* Keep at least two labels, and three where the second level is a public
     suffix of the kind Australian councils use (gov.au, com.au, org.au...). */
  const twoLevel = parts.length >= 3 && /^(gov|com|org|net|edu|asn|id|nsw|vic|qld|sa|wa|tas|nt|act)$/.test(parts[parts.length - 2]);
  const keep = twoLevel ? 3 : 2;
  /* Sister hosts at the same depth: drop the first label. */
  return parts.length > keep ? parts.slice(1).join('.') : h;
}
export type CorsPolicy = { mode: 'list' | 'any' | 'site'; list: string[] };
export function corsPolicy(env: NodeJS.ProcessEnv = process.env): CorsPolicy {
  const raw = String(env.CORS_ORIGINS || '').trim();
  if (raw === '*') return { mode: 'any', list: [] };
  const list = raw.split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
  return list.length ? { mode: 'list', list } : { mode: 'site', list: [] };
}
/** Whether a browser on `origin` may call this API, for a request that reached
 *  the API at `requestHost` (its Host, or X-Forwarded-Host behind a proxy). */
export function originAllowed(origin: string | undefined, requestHost: string, policy: CorsPolicy, production: boolean): boolean {
  if (!origin) return true;                    // not a cross-origin browser request
  if (policy.mode === 'any') return true;
  const o = origin.replace(/\/$/, '');
  if (policy.mode === 'list') return policy.list.includes(o);
  let oh = '';
  try { oh = new URL(o).hostname.toLowerCase(); } catch { return false; }
  if (!production && (oh === 'localhost' || oh === '127.0.0.1' || oh === '::1' || oh === '[::1]')) return true;
  const rh = String(requestHost || '').toLowerCase().replace(/:\d+$/, '');
  if (!rh) return false;
  return oh === rh || (siteOf(oh) === siteOf(rh) && siteOf(rh).includes('.'));
}

/* ---- SEC-03: the session cookie ------------------------------------------------
 * The staff app used to keep its session token in localStorage, where any script
 * that ever ran on the page (one stored XSS has been found and fixed already)
 * could read it and replay it from anywhere until it expired.
 *
 * Now, after sign-in, the API also sets the session in an HttpOnly cookie, which
 * no script can read. The staff app keeps the token in memory only; after a
 * reload it asks POST /api/auth/session, with the cookie, for the token back. That
 * request needs the X-LGERP-CSRF header (which a form on another site cannot
 * send, and which makes the browser ask the CORS allow-list first) and an Origin
 * on the allow-list, so another site can neither read the answer nor cause it.
 * Every other request still carries the token as a Bearer header, so no existing
 * route and no CSRF exposure changes.
 *
 * THE FALLBACK. SESSION_COOKIES=off stops the API setting the cookie, and a
 * browser that does not send it back (an API on an unrelated domain, a strict
 * privacy setting) is noticed by the staff app straight after sign-in, which then
 * keeps the token the old way. Either way nobody is locked out.
 * ===========================================================================*/
export const CSRF_HEADER = 'x-lgerp-csrf';
export function sessionCookiesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(off|false|0|no|token)$/i.test(String(env.SESSION_COOKIES ?? '').trim());
}
export function sessionCookieName(council: string): string {
  return `lgerp_sid_${String(council || 'x').toUpperCase().replace(/[^A-Z0-9_]/g, '')}`;
}
export function readCookie(req: any, name: string): string | null {
  const raw = String(req?.headers?.cookie || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) { try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; } }
  }
  return null;
}
/** The Set-Cookie value. HttpOnly always; Secure when the request arrived over
 *  TLS (directly or through the trusted proxy); SameSite=Lax so a sister host
 *  (staff.x calling api.x) still sends it and an unrelated site does not. */
export function sessionCookieHeader(name: string, token: string | null, opts: { secure: boolean; maxAgeSeconds: number }): string {
  const bits = [`${name}=${token ? encodeURIComponent(token) : ''}`, 'Path=/api/auth', 'HttpOnly', 'SameSite=Lax'];
  if (opts.secure) bits.push('Secure');
  bits.push(token ? `Max-Age=${Math.max(60, Math.floor(opts.maxAgeSeconds))}` : 'Max-Age=0');
  return bits.join('; ');
}
export function requestIsSecure(req: any): boolean {
  if (req?.secure || req?.protocol === 'https') return true;
  return !!process.env.TRUST_PROXY && String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

/* ---- SEC-04: well-known database passwords --------------------------------------- */
const WEAK_DB_PASSWORDS = new Set(['', 'postgres', 'lgerp', 'password', 'admin', 'changeme', 'secret', '123456', 'root']);
export function databaseSecretFaults(env: NodeJS.ProcessEnv = process.env, production = false): { faults: Fault[]; fatal?: string } {
  const faults: Fault[] = [];
  if (!production) return { faults };
  const urls = [env.DATABASE_URL, ...(() => { try { return (JSON.parse(env.TENANT_REGISTRY || '[]') as any[]).map((t) => t?.connectionString); } catch { return []; } })()].filter(Boolean) as string[];
  const weak = urls.filter((u) => { try { return WEAK_DB_PASSWORDS.has(decodeURIComponent(new URL(u).password || '')); } catch { return false; } });
  if (weak.length) {
    const msg = `Production connects to its database with a well-known default password (${weak.length} connection${weak.length === 1 ? '' : 's'}).`;
    if (isTrue(env.LGERP_STRICT_SECRETS)) return { faults, fatal: `${msg} LGERP_STRICT_SECRETS is set, so the API has not started.` };
    faults.push({ code: 'weak-db-password', severity: 'error', message: msg, fix: 'Change the database password (ALTER ROLE ... PASSWORD ...), put the new one in the server\'s .env, and keep the database port closed to everything but the API.' });
  }
  return { faults };
}

/* ---- SEC-05: request bodies ------------------------------------------------------ */
/** The largest body a request may carry. Signed-in requests keep the 30 MB the
 *  photo and document uploads need (each service still caps its own files). A
 *  request with NO session, which anybody on the internet can send, may post
 *  only a small body, except on the public resident paths that take a photo. */
export const BODY_LIMIT_SIGNED_IN = 30 * 1024 * 1024;
export const BODY_LIMIT_PUBLIC_UPLOAD = 12 * 1024 * 1024;
export const BODY_LIMIT_ANONYMOUS = 256 * 1024;
/* The prefixes of every controller that has a public (no staff session) route,
   so an applicant's CV, a signature, a resident's photo or a provider's webhook
   still fits. Anything else without a session is refused above 256 KB, and it
   would be refused for having no session anyway. */
const PUBLIC_UPLOAD_PATHS = ['portal', 'public', 'auth', 'abr', 'brand', 'cc', 'channels', 'community', 'community-grants', 'field-service', 'i18n', 'integration', 'libraries',
  'maps', 'payments', 'recruitment', 'rooms', 'scim', 'settlements', 'signing', 'sportsgrounds', 'sr/surveys', 'surveys', 'theme', 'venue/events', 'resident', 'forms', 'webhooks', 'webhook', 'inbound', 'email-in', 'exchange']
  .map((p) => new RegExp(`^/api/${p.replace(/[/]/g, '\\/')}(/|$)`));
export function bodyLimitFor(req: any, council?: string | null): number {
  const auth = String(req?.headers?.authorization || '');
  if (/^Bearer\s+\S+/i.test(auth)) return BODY_LIMIT_SIGNED_IN;
  if (council && readCookie(req, sessionCookieName(council))) return BODY_LIMIT_SIGNED_IN;
  const path = String(req?.originalUrl || req?.url || '').split('?')[0];
  if (PUBLIC_UPLOAD_PATHS.some((re) => re.test(path))) return BODY_LIMIT_PUBLIC_UPLOAD;
  return BODY_LIMIT_ANONYMOUS;
}

/* ---- the faults found at start-up, for /ready and the operations checks ------------ */
let startupFaults: Fault[] = [];
export function recordStartupFaults(f: Fault[]): void { startupFaults = [...f]; }
export function transportFaults(): Fault[] { return [...startupFaults]; }
