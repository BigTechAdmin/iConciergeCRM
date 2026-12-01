// Thin API client for the LGERP Property module.
import { cacheGet, cachePut, enqueue, newIdemKey, initOffline, flush, clearCache, purgeNotOwnedBy, type OutboxItem } from './offline';
import { markSaved, NOT_A_SAVE } from './unsavedGuard';
import { collapseInFlight, forgetSubmission, keyForSubmission, markCompleted, signature } from './submission';
/* What a capped register's count endpoint returns: the true total the filters
   match and the ceiling the list read applied. The screen compares the two and
   says so when they differ, instead of presenting a page as a whole register.
   See CappedRegisterNotice.tsx. */
import type { RegisterCount } from './CappedRegisterNotice';
// Resolved at RUN time. `VITE_API_BASE` is baked in at build time and names
// `localhost`, which is only ever correct on the machine running the API — so
// the staff app could not be opened from another desk without rebuilding it.
// In order: whatever the static server wrote into window.__LGERP__ (one
// environment variable, no rebuild); else the host this page came from, which
// on a council LAN is exactly right; else the build-time value.
const API_BASE: string = (() => {
  const trim = (u: string) => u.replace(/\/+$/, '');
  const cfg = (window as any).__LGERP__ as { apiUrl?: string; apiPort?: string | number } | undefined;
  if (cfg?.apiUrl) return trim(String(cfg.apiUrl));
  const loc = window.location;
  if (loc.protocol === 'http:' || loc.protocol === 'https:') {
    if (cfg?.apiPort) return trim(`${loc.protocol}//${loc.hostname}:${cfg.apiPort}`);
    // No port means 80/443, i.e. a reverse proxy — behind one the API shares the
    // page's origin rather than sitting on a port of its own.
    if (!loc.port) return trim(`${loc.protocol}//${loc.host}`);
    return trim(`${loc.protocol}//${loc.hostname}:3000`);
  }
  return trim((import.meta as any).env?.VITE_API_BASE ?? 'http://localhost:3000');
})();
/* The council this staff app works for: the code its static server was started
   with (LGERP_COUNCIL), as every other runtime setting arrives. It was written
   in as DEMO, so on an install for any other council every staff call, the
   Brand screen's save among them, went to the DEMO council. */
const COUNCIL: string = (() => {
  const c = String(((window as any).__LGERP__ || {}).councilCode || '').trim();
  return /^[A-Za-z0-9_-]{1,40}$/.test(c) ? c : 'DEMO';
})();
/** The council this app serves, for the language service (22). */
export const councilCode: string = COUNCIL;
/** The API's own address, for screens that must tell an outside system where to call (the SCIM tenant URL). */
export function apiBaseUrl(): string { return API_BASE; }

// ---- Auth token (persisted so a refresh keeps you signed in) -----------------
const TOKEN_KEY = 'lgerp.token';
let authToken: string | null = (() => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } })();
/* WF-C6: who this device's offline writes belong to. Kept beside the token so a
   queued write is replayed only under the person who made it. */
const OWNER_KEY = 'lgerp.owner';
let sessionOwner: string | null = (() => { try { return localStorage.getItem(OWNER_KEY); } catch { return null; } })();
export function setSessionOwner(id: string | null) {
  const before = sessionOwner;
  sessionOwner = id;
  try { id ? localStorage.setItem(OWNER_KEY, id) : localStorage.removeItem(OWNER_KEY); } catch { /* ignore */ }
  if (id && before !== id) { clearCache(); purgeNotOwnedBy(id); }
}
/* ---- Build 56 (remediation plan SEC-03): the session in an HttpOnly cookie ----
 * The token used to be kept in localStorage, where any script that ever ran on
 * the page could read it and replay it from anywhere. Now, straight after
 * sign-in, the API is asked to put the session in an HttpOnly cookie (which no
 * script can read), and the page holds the token in memory only. After a reload
 * restoreSession() asks the API for it back, using the cookie. If the cookie does
 * not come back (the server has SESSION_COOKIES=off, or the API is on an
 * unrelated domain the browser will not send cookies to), the token is kept in
 * localStorage as before, so nobody is ever locked out. */
let cookieSession = false;
export function sessionMode(): 'cookie' | 'storage' | 'none' { return !authToken ? 'none' : cookieSession ? 'cookie' : 'storage'; }
async function sessionCall(path: string, bearer?: string | null): Promise<any> {
  const r = await fetch(`${API_BASE}${path}`, {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-Council-Code': COUNCIL, 'X-LGERP-CSRF': '1', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
  });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(body?.message || `HTTP ${r.status}`), { status: r.status });
  return body;
}
async function adoptCookie(t: string) {
  try {
    const a = await sessionCall('/api/auth/session/adopt', t);
    if (!a?.cookie) return;
    const back = await sessionCall('/api/auth/session');
    if (back?.token === t && authToken === t) {
      cookieSession = true;
      try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
    }
  } catch { /* the fallback: the token stays where setToken put it */ }
}
/** After a reload: get the session back from the cookie, if there is one. */
export async function restoreSession(): Promise<boolean> {
  if (authToken) { void adoptCookie(authToken); return true; }   // an older stored token: move it into the cookie
  try {
    const r = await sessionCall('/api/auth/session');
    if (r?.token) { authToken = r.token; cookieSession = true; refreshDownloadTicket(); return true; }
  } catch { /* not signed in, or cookies are off */ }
  return false;
}
export function setToken(t: string | null) {
  authToken = t;
  cookieSession = false;
  /* Stored at once so a reload in the next second does not sign the officer
     out; removed again as soon as the cookie is confirmed. */
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
  if (!t) clearCache();
  downloadTicket = null;
  if (t) { refreshDownloadTicket(); void adoptCookie(t); }   // pre-warm a ticket so download links work immediately
}
export function getToken() { return authToken; }
/** Called when the API reports the session is no longer valid (401). */
let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) { onUnauthorized = fn; }

// ---- Download tickets --------------------------------------------------------
// A short-lived, GET-only signed ticket used for print/export/file links opened
// in a new browser tab, so the long-lived session token is NEVER placed in a URL
// (which would leak it to logs / history / Referer). Cached client-side and
// refreshed before it expires; downloads are user-initiated so a ticket is
// essentially always present by the time a link is clicked.
let downloadTicket: string | null = null;
let ticketTimer: ReturnType<typeof setTimeout> | null = null;
/* WHEN THE TICKET RUNS OUT, by the clock rather than by the timer. A laptop
   that slept, or a tab the browser throttled, misses the refresh timer, and the
   ticket it is still holding has expired: every photo on the iWasteless
   noticeboard then drew as a broken image. withToken() now treats a ticket
   within fifteen seconds of its expiry as no ticket at all and fetches a new
   one, and freshDownloadTicket() lets a screen wait for it before it draws. */
let ticketExpiresAt = 0;
let ticketInFlight: Promise<void> | null = null;
async function refreshDownloadTicket(): Promise<void> {
  if (!authToken) return;
  if (ticketInFlight) return ticketInFlight;
  ticketInFlight = (async () => { try { await refreshDownloadTicketNow(); } finally { ticketInFlight = null; } })();
  return ticketInFlight;
}
async function refreshDownloadTicketNow() {
  try {
    const r = await req('/api/auth/download-ticket');
    downloadTicket = r?.ticket || null;
    ticketExpiresAt = Date.now() + (Number(r?.expiresIn) || 300) * 1000;
    if (ticketTimer) clearTimeout(ticketTimer);
    // refresh a little before the server-side expiry (default 300s)
    const ms = Math.max(30, (Number(r?.expiresIn) || 300) - 45) * 1000;
    ticketTimer = setTimeout(refreshDownloadTicket, ms);
  } catch { /* a link click will still try; worst case the user re-clicks */ }
}
/** Append a short-lived download ticket to a URL opened outside fetch. */
const ticketStale = () => !downloadTicket || Date.now() > ticketExpiresAt - 15000;
export function withToken(url: string) {
  if (ticketStale()) { refreshDownloadTicket(); if (!downloadTicket || Date.now() > ticketExpiresAt) return url; }
  return url + (url.includes('?') ? '&' : '?') + 'dl=' + encodeURIComponent(downloadTicket as string);
}
/** Ensure a download ticket exists before opening a link in a new tab. */
export async function ensureDownloadTicket() { if (ticketStale()) await refreshDownloadTicket(); }
/** A ticket that will last long enough to load what is about to be drawn. */
export async function freshDownloadTicket() { if (ticketStale()) await refreshDownloadTicket(); }
/** Get a new ticket now, whatever the clock says (an image was refused). */
export async function renewDownloadTicket() { await refreshDownloadTicket(); }
// Warm a ticket on load if a session was restored from storage.
if (authToken) refreshDownloadTicket();

function screenName(): string {
  try {
    const raw = (typeof window !== 'undefined' ? (window.location.hash || window.location.pathname || '') : '').replace(/^#\/?/, '');
    return ('staff:' + (raw.split('?')[0] || 'home')).replace(/[^A-Za-z0-9:/_.-]/g, '').slice(0, 100);
  } catch { return 'staff'; }
}

function buildHeaders(extra?: HeadersInit): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'X-Council-Code': COUNCIL,
    /* Which screen asked, for "who viewed this record" (CRM-13). ASCII only,
       because a header cannot carry anything else. */
    'X-LGERP-Screen': screenName(),
    ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    ...((extra as Record<string, string>) || {}),
  };
}

// Paths we never cache or queue: auth (login/logout must reach the server live)
// and the short-lived download ticket (pointless offline).
const NO_OFFLINE = (path: string) => path.includes('/api/auth/');

// Routes that are PART of signing in. A 401 from one of these means "that
// attempt was wrong", not "your session expired" — see the note where this is
// used in `send`.
const SIGN_IN_PATHS = ['/auth/login', '/auth/sso/callback', '/auth/saml/complete', '/auth/mfa/verify', '/auth/mfa/enrol/start', '/auth/mfa/enrol/complete'];

/**
 * The single API transport. Adds offline behaviour transparently:
 *   - GET: cache successful responses; when offline, serve the cached copy.
 *   - Mutations: attach an Idempotency-Key; when offline (or the network drops),
 *     queue the write in the durable outbox and return a "queued" result — it
 *     syncs automatically on reconnect, and the server dedupes the replay.
 */
/* ---- HOSTED CARD ENTRY (BR-14) -------------------------------------------
 * When the council's gateway takes the card on the bank's own page, a card
 * payment answers 409 HOSTED_CHECKOUT with the bank's page. This is where
 * every screen's pay call is finished, so no screen needs to know: the page
 * is shown (HostedCheckout.tsx registers how), and when the person is done the
 * same call is sent again with the payment's reference, waiting while the
 * bank is still finishing. What comes back is what the screen always got. */
type HostedCheckoutPlan = { reference: string; pageUrl: string; chargeAmount?: number; notice?: string; expiresInSeconds?: number };
let hostedCheckoutUi: ((plan: HostedCheckoutPlan) => Promise<string>) | null = null;
export function registerHostedCheckout(ui: ((plan: HostedCheckoutPlan) => Promise<string>) | null) { hostedCheckoutUi = ui; }
export function absoluteApiUrl(u: string): string { return /^https?:\/\//i.test(u) ? u : `${API_BASE}${u.startsWith('/') ? '' : '/'}${u}`; }
async function finishHosted(path: string, opts: RequestInit, e: any) {
  if (!hostedCheckoutUi) throw e;
  const plan = e.body.checkout as HostedCheckoutPlan;
  const reference = await hostedCheckoutUi(plan);
  let body: any = {};
  try { body = opts.body ? JSON.parse(String(opts.body)) : {}; } catch { body = {}; }
  delete body.hosted;
  const next = { ...opts, body: JSON.stringify({ ...body, hostedReference: reference }) };
  for (let i = 0; i < 45; i++) {
    try { return await reqRaw(path, next); } catch (err: any) {
      if (err?.status === 409 && err?.body?.code === 'HOSTED_PENDING') { await new Promise((r) => setTimeout(r, 2000)); continue; }
      throw err;
    }
  }
  throw new Error(`The bank has not finished with this payment yet. Do not take it again: check the payment register for ${reference} in a few minutes.`);
}
/** Where each queue of resident app applications is served (16 November). */
const RES_APP_BASE: Record<string, string> = {
  animals: '/api/resident-applications/animals', pools: '/api/resident-applications/poolfire/pools',
  fire: '/api/resident-applications/poolfire/fire', premises: '/api/resident-applications/premises',
};
async function req(path: string, opts: RequestInit = {}) {
  try { return await reqRaw(path, opts); } catch (e: any) {
    if (e?.status === 409 && e?.body?.code === 'HOSTED_CHECKOUT' && e?.body?.checkout?.pageUrl) return finishHosted(path, opts, e);
    throw e;
  }
}
async function reqRaw(path: string, opts: RequestInit = {}) {
  const method = String(opts.method || 'GET').toUpperCase();
  const isMutation = method !== 'GET' && method !== 'HEAD';
  if (!isMutation) return send(path, opts, method, false, '', '');

  // Idempotency is now per SUBMISSION, not per call. A fresh key on every call
  // protected only against the outbox replaying a write whose response was lost;
  // it did nothing about someone clicking Submit twice, which is two calls, two
  // keys and two records. `signature` identifies "the same write", the in-flight
  // collapse hands a second click the first click's promise, and an identical
  // write moments after one completed reuses its key so the SERVER recognises
  // the replay. See submission.ts.
  const sig = signature(method, path, (opts.body as string) ?? null);
  const idemKey = (opts.headers as any)?.['Idempotency-Key'] || keyForSubmission(sig, newIdemKey);
  return collapseInFlight(sig, () => send(path, opts, method, true, idemKey, sig));
}

/**
 * Is the LGERP server answering?
 *
 * This exists to tell two very different failures apart. A `fetch` that throws
 * says only "the request did not come back" — it cannot say whether the person
 * is on a train with no signal or whether the API on their own machine has not
 * finished starting. Those need opposite words and opposite behaviour, and
 * telling somebody they are offline while they are staring at a working browser
 * is the kind of message that makes a product feel broken.
 *
 * `/health` is deliberate: it is unauthenticated, tiny, and answers as soon as
 * the API can serve anything at all.
 */

/**
 * Which environment is this — production, or a copy people experiment with?
 *
 * Unauthenticated, and deliberately so: the "You are logged into the Test
 * environment" band is drawn ACROSS THE SIGN-IN PAGE. Signing in is the single
 * most common moment for somebody to be in the wrong window, because it is the
 * moment they have two of them open and are choosing between them. A banner that
 * waits for authentication is a banner that appears after the mistake.
 *
 * Never throws and never rejects. A banner is a safety device: it must not be
 * able to take the app down, and a server that has not finished starting must
 * not produce a red screen. An unreachable API answers `null` and the banner
 * falls back to what the static web server already told the page
 * (`window.__LGERP__.environment`), which is there from the first paint.
 */
export type EnvironmentAnswer = {
  environment: string;
  environmentLabel: string;
  isProduction: boolean;
  banner: string;
  outboundBlocked?: boolean;
  databaseStamp?: string | null;
  databaseStampMismatch?: boolean;
  mismatchWarning?: string;
  /** When and at which point in the year a test or training copy was taken. */
  copyTaken?: string;
  /** The other environments this install knows the address of (11 November). */
  switchTo?: Array<{ environment: string; label: string; url: string }>;
};

export async function fetchEnvironment(timeoutMs = 4000): Promise<EnvironmentAnswer | null> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const r = await fetch(`${API_BASE}/environment`, {
      signal: ctrl.signal, cache: 'no-store', headers: { 'X-Council-Code': COUNCIL },
    });
    clearTimeout(t);
    if (!r.ok) return null;
    const j = await r.json();
    return (j && typeof j.environment === 'string') ? j as EnvironmentAnswer : null;
  } catch { return null; }
}

/** The build the server is running (from /health), so a screen can show it. */
export async function fetchBuild(): Promise<string | null> {
  try { const r = await fetch(`${API_BASE}/health`, { cache: 'no-store' }); if (!r.ok) return null; const j = await r.json(); return typeof j?.build === 'string' ? j.build : null; } catch { return null; }
}

export async function apiReachable(timeoutMs = 2500): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const r = await fetch(`${API_BASE}/health`, { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(t);
    return r.ok;
  } catch { return false; }
}

/** Wait (bounded) for the server to start answering. Resolves true as soon as it
 *  does, false if it never does within the window. */
export async function waitForApi(totalMs = 45000, everyMs = 1000): Promise<boolean> {
  const until = Date.now() + totalMs;
  for (;;) {
    if (await apiReachable()) return true;
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

/** The browser's own view of connectivity. Not authoritative — a laptop can be
 *  "online" and still unable to reach a server — but a definite `false` is. */
const browserOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

async function send(path: string, opts: RequestInit, method: string, isMutation: boolean, idemKey: string, sig: string, attempt = 0) {
  const headers = buildHeaders({ ...(opts.headers as any), ...(idemKey ? { 'Idempotency-Key': idemKey } : {}) });

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...opts, headers });
  } catch (netErr) {
    // ---- The request did not come back --------------------------------------
    if (isMutation && !NO_OFFLINE(path)) {
      await enqueue({ key: idemKey, method, path, body: (opts.body as string) ?? null, ts: Date.now(), owner: sessionOwner });
      // Return an optimistic, clearly-flagged result so the user can keep working.
      return { ok: true, queued: true, offline: true, id: 'pending:' + idemKey };
    }
    if (!isMutation && !NO_OFFLINE(path)) {
      const cached = await cacheGet(path);
      if (cached) return cached.body;
    }

    // Nothing is queued or cached for this one, so it has to either succeed or
    // explain itself. When the browser still believes it is online, the likely
    // cause is that the API has not finished starting — Start.bat opens the
    // website and the server at the same time, and the website is ready first.
    // Making somebody click Sign in three times while the server boots is not an
    // error condition, it is an unfinished wait, so we do the waiting.
    //
    // Only reads and sign-in are retried. A write that failed mid-flight might
    // already have reached the server, and quietly sending it again is how you
    // get two of something; those go to the outbox above instead.
    const retryable = !isMutation || path.endsWith('/auth/login');
    if (retryable && !browserOffline() && attempt === 0) {
      if (await waitForApi(20000)) return send(path, opts, method, isMutation, idemKey, sig, attempt + 1);
    }
    if (browserOffline()) {
      throw new Error("You're offline and this hasn't been saved on your device yet — reconnect to load it.");
    }
    throw new Error('The iConciergeCRM server isn’t answering yet. If you have just started it, give it a few seconds and try again — otherwise check that the server window is still open.');
  }

  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  // A 401 normally means "your session died" — drop the token and bounce to the
  // sign-in screen. The SIGN-IN routes are the exception: there is no session to
  // lose there, and a wrong password, a wrong authenticator code or a stale SSO
  // state all answer 401. Treating those as an expired session would remount the
  // login screen mid-flow and throw away the multi-factor challenge the person
  // was part-way through, making a mistyped code look like a crash.
  if (res.status === 401 && !SIGN_IN_PATHS.some((p) => path.endsWith(p))) { setToken(null); onUnauthorized(); }
  if (!res.ok) {
    const msg = body?.errors?.join('; ') || body?.message || `Request failed (${res.status})`;
    // The MESSAGE is what a person reads, and it is the only thing most screens
    // want. A few refusals are not just a sentence, though — they are a decision
    // point the screen has to branch on, and the server says which by putting a
    // `code` in the body beside the message: LATE_ITEM_EXCEPTION_REQUIRED opens
    // the exception path, STALE_SECTION returns the current text so an author's
    // words are not lost, NO_QUORUM and AI_DRAFT_UNCONFIRMED name what has to
    // happen first. Flattening the response to its message threw all of that
    // away, so the whole body travels on the error and the message stays what
    // `e.message` returns for the ~700 call sites that only want the sentence.
    const err: any = new Error(msg);
    err.status = res.status;
    err.body = body;
    /* A REFUSED WRITE RELEASES ITS KEY. Nothing was created, so the replay
       window has nothing to protect, and holding the key means a corrected
       retry with an identical body is answered with the original refusal
       instead of being run. See forgetSubmission. */
    if (isMutation && sig) forgetSubmission(sig);
    throw err;
  }
  // A write reached the server — if any earlier writes are queued, this is a good
  // moment to drain the outbox.
  if (isMutation) { markCompleted(sig, idemKey); flush(); if (!NOT_A_SAVE.test(path)) markSaved(); }
  // Cache successful reads so they're available offline next time.
  if (!isMutation && !NO_OFFLINE(path)) cachePut(path, body);
  return body;
}

// Wire the sync engine: how to replay a queued write (same key → server dedupes).
initOffline(async (item: OutboxItem) => {
  /* Signed out: keep it queued and try again once somebody signs in. */
  if (!authToken) throw new Error('signed out');
  if (item.owner && sessionOwner && item.owner !== sessionOwner) {
    return { status: 0, body: null, refused: 'Saved on this device by a different person, so it was not sent under your name.' };
  }
  const res = await fetch(`${API_BASE}${item.path}`, {
    method: item.method,
    headers: buildHeaders({ 'Idempotency-Key': item.key }),
    body: item.body ?? undefined,
  });
  let body: any = null; try { const t = await res.text(); body = t ? JSON.parse(t) : null; } catch { /* non-JSON */ }
  return { status: res.status, body };
});

// ---- Authentication ----------------------------------------------------------
export const auth = {
  login: async (username: string, password: string) => {
    const r = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
    if (r?.token) setToken(r.token);
    if (r?.token && r?.user?.id) setSessionOwner(String(r.user.id));
    return r as { token: string; user: any };
  },
  me: async (): Promise<any> => { const u = await req('/api/auth/me'); if (u?.id) setSessionOwner(String(u.id)); return u; },
  logout: async () => { try { await req('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ } setToken(null); },
  changePassword: (oldPassword: string, newPassword: string) => req('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ oldPassword, newPassword }) }),
  /**
   * The council's password rules, and — when a candidate is supplied — a verdict
   * on it from the SAME code that decides whether it may be saved. Unauthenticated,
   * because the two screens that need it (the forced change at first sign-in, and
   * resident registration in the app) have no session yet. Call with no argument
   * for the rules alone.
   */
  passwordCheck: (password?: string, identifiers?: string[]): Promise<{ policy: any; strength?: any }> =>
    req('/api/auth/password-check', { method: 'POST', body: JSON.stringify(password == null ? {} : { password, identifiers: identifiers ?? [] }) }),
  /** Ask everybody whose password predates the current policy to choose a new one
   *  at their next sign-in. `all` widens it to every account. */
  requirePasswordChange: (all = false) => req('/api/users/require-password-change', { method: 'POST', body: JSON.stringify({ all }) }),
  // administration
  roles: (): Promise<any[]> => req('/api/roles'),
  saveRole: (dto: any) => req('/api/roles', { method: 'POST', body: JSON.stringify(dto) }),
  users: (): Promise<any[]> => req('/api/users'),
  /* Temporary access: a role lent for a date range (migration 0328). */
  accessGrants: (scope?: 'all'): Promise<any[]> => req(`/api/access-grants${scope ? `?scope=${scope}` : ''}`),
  userAccessGrants: (userId: string): Promise<any[]> => req(`/api/users/${userId}/access-grants`),
  grantAccess: (userId: string, dto: { roleId: string; startsOn: string; endsOn: string; reason: string }) => req(`/api/users/${userId}/access-grants`, { method: 'POST', body: JSON.stringify(dto) }),
  revokeAccess: (id: string, reason: string) => req(`/api/access-grants/${id}/revoke`, { method: 'POST', body: JSON.stringify({ reason }) }),
  /* Integration (migration 0331). */
  integrationClients: (): Promise<any[]> => req('/api/integration/clients'),
  /** Every outside system, its status and where its settings are (Administration, Integrations). */
  integrationDirectory: (): Promise<any[]> => req('/api/integration/directory'),
  createIntegrationClient: (dto: any): Promise<any> => req('/api/integration/clients', { method: 'POST', body: JSON.stringify(dto) }),
  rotateIntegrationClient: (id: string): Promise<any> => req(`/api/integration/clients/${id}/rotate`, { method: 'POST' }),
  revokeIntegrationClient: (id: string) => req(`/api/integration/clients/${id}/revoke`, { method: 'POST' }),
  openApi: (): Promise<any> => req('/api/integration/openapi.json'),
  reportingViews: (): Promise<any[]> => req('/api/integration/reporting'),
  rebuildReportingViews: (): Promise<any[]> => req('/api/integration/reporting/rebuild', { method: 'POST' }),
  /* Payment settlements (migration 0333). */
  previewSettlement: (channel: string, dto: any): Promise<any> => req(`/api/settlements/${channel}/preview`, { method: 'POST', body: JSON.stringify(dto) }),
  loadSettlement: (channel: string, dto: any): Promise<any> => req(`/api/settlements/${channel}/import`, { method: 'POST', body: JSON.stringify(dto) }),
  settlementFiles: (): Promise<any[]> => req('/api/settlements/files'),
  unmatchedSettlements: (): Promise<any[]> => req('/api/settlements/unmatched'),
  applySettlement: (id: string, assessmentNumber: string) => req(`/api/settlements/items/${id}/apply`, { method: 'POST', body: JSON.stringify({ assessmentNumber }) }),
  paybleConfig: (): Promise<any> => req('/api/settlements/payble'),
  savePaybleConfig: (dto: any): Promise<any> => req('/api/settlements/payble', { method: 'PATCH', body: JSON.stringify(dto) }),
  /* Access reviews (migration 0330). */
  accessReviews: (scope?: 'pending' | 'all'): Promise<any[]> => req(`/api/access-reviews${scope ? `?scope=${scope}` : ''}`),
  accessReviewReport: (): Promise<any[]> => req('/api/access-reviews/report'),
  runAccessReviews: (round = true): Promise<{ fromChanges: number; periodic: number; skipped: number }> => req('/api/access-reviews/run', { method: 'POST', body: JSON.stringify({ round }) }),
  actionAccessReview: (id: string, note: string) => req(`/api/access-reviews/${id}/action`, { method: 'POST', body: JSON.stringify({ note }) }),
  saveUser: (dto: any) => req('/api/users', { method: 'POST', body: JSON.stringify(dto) }),
  resetUserPassword: (id: string, password: string) => req(`/api/users/${id}/reset-password`, { method: 'POST', body: JSON.stringify({ password }) }),
  setUserActive: (id: string, isActive: boolean) => req(`/api/users/${id}/active`, { method: 'PATCH', body: JSON.stringify({ isActive }) }),
  deleteUser: (id: string) => req(`/api/users/${id}`, { method: 'DELETE' }),
  /** The staff record a sign-in opens in My Workspace (crm-2026-11-05c). */
  staffRecords: (q?: string): Promise<any[]> => req(`/api/staff-records${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  linkStaffRecord: (userId: string, employeeId: string | null, replace = false) => req(`/api/users/${userId}/staff-record`, { method: 'POST', body: JSON.stringify({ employeeId, replace }) }),
  loginEvents: (q?: string): Promise<any[]> => req(`/api/login-events${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  onlineUsers: (): Promise<any[]> => req('/api/online-users'),

  // ---- Single sign-on (OpenID Connect) --------------------------------------
  // `ssoStatus` is the only one the sign-in screen calls unprompted. With no
  // provider configured it answers { enabled: false } and nothing else here is
  // ever reached, so a council without an identity provider sees no change.
  ssoStatus: (): Promise<{ enabled: boolean; providerName?: string }> => req('/api/auth/sso/status'),
  ssoStart: (): Promise<{ authorizeUrl: string; state: string; browserToken: string }> => req('/api/auth/sso/start', { method: 'POST', body: '{}' }),
  ssoCallback: async (code: string, state: string, browserToken: string) => {
    const r = await req('/api/auth/sso/callback', { method: 'POST', body: JSON.stringify({ code, state, browserToken }) });
    if (r?.token) setToken(r.token);
    if (r?.token && r?.user?.id) setSessionOwner(String(r.user.id));
    return r;
  },
  ssoEndSession: (): Promise<{ url: string | null }> => req('/api/auth/sso/end-session'),
  // ---- SAML 2.0 (CRM-16): the identity provider posts to the API, which sends
  // the browser back here with a one-minute single-use code in the fragment.
  samlStatus: (): Promise<{ enabled: boolean; providerName?: string }> => req('/api/auth/saml/status'),
  samlStart: (): Promise<{ redirectUrl: string }> => req('/api/auth/saml/start', { method: 'POST', body: '{}' }),
  samlComplete: async (code: string) => {
    const r = await req('/api/auth/saml/complete', { method: 'POST', body: JSON.stringify({ code }) });
    if (r?.token) setToken(r.token);
    if (r?.token && r?.user?.id) setSessionOwner(String(r.user.id));
    return r;
  },
  // ---- NF08/NF09 (build 45): more than one identity provider, and finding the
  // right one from an email address.
  idpStatus: (): Promise<{ providers: { id: string; protocol: string; label: string }[]; emailFirst: boolean; localAllowed: boolean }> => req('/api/auth/idp/status'),
  idpDiscover: (email: string): Promise<{ mode: 'redirect' | 'local' | 'choose'; provider?: { id: string; protocol: string; label: string }; providers?: any[] }> => req('/api/auth/idp/discover', { method: 'POST', body: JSON.stringify({ email }) }),
  idpStart: (provider: string): Promise<any> => req('/api/auth/idp/start', { method: 'POST', body: JSON.stringify({ provider }) }),
  idpList: (): Promise<any> => req('/api/admin/idp'),
  idpSave: (dto: any): Promise<any> => req('/api/admin/idp', { method: 'POST', body: JSON.stringify(dto) }),
  idpPrimaryDomains: (dto: any): Promise<any> => req('/api/admin/idp/primary-domains', { method: 'POST', body: JSON.stringify(dto) }),
  samlConfig: (): Promise<any> => req('/api/admin/saml/config'),
  saveSamlConfig: (dto: any) => req('/api/admin/saml/config', { method: 'POST', body: JSON.stringify(dto) }),

  // ---- Multi-factor authentication ------------------------------------------
  mfaVerify: async (mfaToken: string, code: string) => {
    const r = await req('/api/auth/mfa/verify', { method: 'POST', body: JSON.stringify({ mfaToken, code }) });
    if (r?.token) setToken(r.token);
    if (r?.token && r?.user?.id) setSessionOwner(String(r.user.id));
    return r;
  },
  // Enrolment while holding only a first-factor challenge (a council that
  // requires MFA with no grace period).
  mfaEnrolStart: (mfaToken: string) => req('/api/auth/mfa/enrol/start', { method: 'POST', body: JSON.stringify({ mfaToken }) }),
  mfaEnrolComplete: async (mfaToken: string, code: string) => {
    const r = await req('/api/auth/mfa/enrol/complete', { method: 'POST', body: JSON.stringify({ mfaToken, code }) });
    if (r?.token) setToken(r.token);
    if (r?.token && r?.user?.id) setSessionOwner(String(r.user.id));
    return r;
  },
  // Signed-in self service.
  mfaStatus: (): Promise<any> => req('/api/auth/mfa/status'),
  mfaEnrol: (): Promise<any> => req('/api/auth/mfa/enrol', { method: 'POST', body: '{}' }),
  mfaConfirm: (code: string) => req('/api/auth/mfa/enrol/confirm', { method: 'POST', body: JSON.stringify({ code }) }),
  mfaDisable: (code: string) => req('/api/auth/mfa/disable', { method: 'POST', body: JSON.stringify({ code }) }),
  mfaNewRecoveryCodes: (code: string) => req('/api/auth/mfa/recovery-codes', { method: 'POST', body: JSON.stringify({ code }) }),

  // ---- Administration --------------------------------------------------------
  ssoConfig: (): Promise<any> => req('/api/admin/sso/config'),
  saveSsoConfig: (dto: any) => req('/api/admin/sso/config', { method: 'POST', body: JSON.stringify(dto) }),
  testSso: (): Promise<any> => req('/api/admin/sso/test', { method: 'POST', body: '{}' }),
  /* WF-H8: Entra group to role mapping, and the SCIM token (admin.config). */
  ssoGroupRoles: (): Promise<any[]> => req('/api/admin/sso/group-roles'),
  addSsoGroupRole: (b: any): Promise<any> => req('/api/admin/sso/group-roles', { method: 'POST', body: JSON.stringify(b) }),
  removeSsoGroupRole: (id: string): Promise<any> => req(`/api/admin/sso/group-roles/${id}`, { method: 'DELETE' }),
  newScimToken: (): Promise<{ token: string; hint: string; note: string }> => req('/api/admin/sso/scim-token', { method: 'POST', body: '{}' }),
  authPolicy: (): Promise<any> => req('/api/admin/sso/policy'),
  saveAuthPolicy: (dto: any) => req('/api/admin/sso/policy', { method: 'POST', body: JSON.stringify(dto) }),
  ssoUnlink: (id: string) => req(`/api/admin/sso/unlink/${id}`, { method: 'POST', body: '{}' }),
  mfaResetUser: (id: string) => req(`/api/admin/mfa/users/${id}/reset`, { method: 'POST', body: '{}' }),
  mfaSetUserRequired: (id: string, required: boolean) => req(`/api/admin/mfa/users/${id}/required`, { method: 'POST', body: JSON.stringify({ required }) }),
  mfaSetRoleRequired: (id: string, required: boolean) => req(`/api/admin/mfa/roles/${id}/required`, { method: 'POST', body: JSON.stringify({ required }) }),
  mfaSetBreakGlass: (id: string, allowed: boolean) => req(`/api/admin/mfa/users/${id}/break-glass`, { method: 'POST', body: JSON.stringify({ allowed }) }),
};

/* ---------------------------------------------------------------------------
 * Administration → Export for EDRMS.
 *
 * LGERP is not an EDRMS. Most councils already run one, and for the councils
 * that do not, the built-in repository must not become a trap: the day they buy
 * Content Manager, twenty years of documents have to be able to leave. This is
 * that door — a folder of decrypted files under a human tree plus an index CSV,
 * which is exactly the shape every EDRMS bulk loader already eats.
 *
 * `exportDestinations` takes NO argument, deliberately. The browser can never
 * name a path; it can only be told which folders the administrator declared in
 * RECORDS_EXPORT_ROOTS. An export writes a decrypted copy of every document the
 * council holds, so a path from a browser would be arbitrary file write — see
 * apps/api/src/records/export/export-destination.ts.
 * ------------------------------------------------------------------------- */
export const recordsExport = {
  destinations: (): Promise<{ configured: boolean; usable: number; note: string;
                              destinations: Array<{ id: string; path: string; ok: boolean; detail: string }> }> =>
    req('/api/records/export/destinations'),
  registers: (): Promise<Array<{ register: string; documents: number; derived: number }>> =>
    req('/api/records/export/registers'),
  /** The dry run. Writes nothing — not a folder, not a state file. */
  preview: (dto: any): Promise<any> => req('/api/records/export/preview', { method: 'POST', body: JSON.stringify(dto) }),
  start: (dto: any): Promise<any> => req('/api/records/export/runs', { method: 'POST', body: JSON.stringify(dto) }),
  runs: (): Promise<any[]> => req('/api/records/export/runs'),
  /** Safe to poll: one small file read on the server. `finished` and
   *  `terminalStatuses` come back with it, because `partially_completed` is
   *  TERMINAL and a poller waiting for 'completed' would hang for ever on the
   *  normal outcome of a real corpus. */
  run: (id: string): Promise<any> => req(`/api/records/export/runs/${id}`),
  resume: (id: string): Promise<any> => req(`/api/records/export/runs/${id}/resume`, { method: 'POST', body: '{}' }),
  manifest: (id: string): Promise<any> => req(`/api/records/export/runs/${id}/manifest`),
};

/** The rows of an export that need a person, downloaded as a file — the same
 *  thing the migration wizard offers, because it is the same job. */
export async function downloadExportFailures(exportId: string) {
  const res = await fetch(`${API_BASE}/api/records/export/runs/${exportId}/failures`, { headers: buildHeaders() });
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = `${exportId}-failures.csv`; a.click();
  URL.revokeObjectURL(url);
}

/* ---------------------------------------------------------------------------
 * The recordkeeping description of ONE stored file.
 *
 * Beside the export and the drop folder because it is the same row they both
 * read: platform.record_metadata, keyed by the table, the column and the row the
 * bytes live in. A person correcting one of these is the reason
 * `metadataSource` exists: once it reads 'edited', no backfill and no
 * re-derivation touches that row again.
 *
 * `update` sends only what changed. The API COALESCEs every column, so a caller
 * that sends a title does not blank the other eleven fields, which is the
 * draft-preservation rule the rest of the product follows. Three fields are
 * deliberately NOT writable here and sending them does nothing: `custodian`,
 * `edrmsRecordNumber` and `edrmsUri` move only when something has genuinely been
 * captured in an EDRMS, and `edrmsRecordType` is a decision about a KIND of
 * record made once on Records Mapping.
 * ------------------------------------------------------------------------- */
export type RecordSecurityMarking = 'public' | 'council' | 'confidential' | 'closed_session';

/**
 * WHAT THE COUNCIL WILL DO WITH THE FILES ON A RECORD, from the server.
 *
 * `known` is false for every entity type that has no publication rule, and a
 * screen that gets that says nothing about publication rather than implying one.
 * Where it is true, `isPublic` is the answer
 * property.gov_report_attachments_are_public gave, and the three sentences are
 * the server's own words for it — see `api.attachmentDisclosure`.
 */
export type AttachmentDisclosure = {
  known: boolean;
  isPublic: boolean | null;
  headline: string | null;
  note: string | null;
  /** How adding ONE annexure changes where the record's OTHER files are printed.
   *  Absent where nothing is known. */
  spread?: string | null;
};

/** How the row came to say what it says. 'edited' means a person wrote it, and
 *  is the value that makes the row immune to re-derivation. */
export type RecordMetadataSource = 'declared' | 'derived' | 'edited' | string;

export type RecordMetadata = {
  blobTable: string;
  blobColumn: string;
  rowId: string;
  title: string | null;
  documentDate: string | null;
  author: string | null;
  registeredBy: string | null;
  registeredAt: string | null;
  registerCode: string | null;
  documentType: string | null;
  recordClass: string | null;
  disposalClass: string | null;
  securityMarking: RecordSecurityMarking | null;
  externalContainer: string | null;
  edrmsRecordType: string | null;
  sourceSystem: string | null;
  sourceReference: string | null;
  custodian: string | null;
  edrmsRecordNumber: string | null;
  edrmsUri: string | null;
  metadataSource: RecordMetadataSource | null;
  updatedAt: string | null;
};

/** Only the eight fields the API will actually write. Everything is optional:
 *  send what changed and nothing else. */
export type RecordMetadataPatch = {
  title?: string;
  documentDate?: string | null;
  author?: string;
  documentType?: string;
  recordClass?: string;
  disposalClass?: string;
  securityMarking?: RecordSecurityMarking;
  externalContainer?: string;
};

export const recordsMetadata = {
  /** The description of one stored file, or null where nothing has described it
   *  yet, a document filed before the backfill reached it. */
  get: (table: string, column: string, rowId: string): Promise<RecordMetadata | null> =>
    req(`/api/records/metadata/${encodeURIComponent(table)}/${encodeURIComponent(column)}/${encodeURIComponent(rowId)}`),
  /** `updated: 0` with `ok: false` means there was no row to correct, which is
   *  not the same as a refusal and is why it answers rather than throwing. */
  update: (table: string, column: string, rowId: string, patch: RecordMetadataPatch): Promise<{ ok: boolean; updated: number }> =>
    req(`/api/records/metadata/${encodeURIComponent(table)}/${encodeURIComponent(column)}/${encodeURIComponent(rowId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) }),
};

/* ---------------------------------------------------------------------------
 * Administration → EDRMS Drop Folder.
 *
 * The other half of the market: the council already runs Content Manager,
 * Objective or TechnologyOne, so LGERP does not keep their documents — it hands
 * them over, one at a time, as they are captured. Each document plus a metadata
 * sidecar is written into a folder the council's own ingestion already watches,
 * and the record number comes back in a return file.
 *
 * TWO THINGS THIS CLIENT MUST NOT LET THE SCREEN BLUR.
 *
 * `written` is not custody. It means the bytes left; it does not mean the EDRMS
 * has them. Custody moves only on a return line naming our token AND their
 * record number, which is why `summary.written` and `summary.captured` are two
 * different numbers here and must stay two different numbers on the screen.
 *
 * A refusal is a RESULT, not an error. `run` and `returns` answer 200 with a
 * sentence when the adapter is off, returns are off, or the folder is claimed by
 * another environment — so they are typed to say so (`status: 'refused'`,
 * `refused: true`) rather than rejecting.
 *
 * And as with `recordsExport`, there is no path anywhere in here. `rootId` names
 * one of the folders declared in EDRMS_DROP_ROOTS in the environment file: this
 * is a writer that runs unattended, and a path from a browser would be arbitrary
 * file write on the council's server.
 * ------------------------------------------------------------------------- */

/** Whose folder this already is. Read off the disk, because the way rule 5 is
 *  actually broken is somebody copying an environment file between machines —
 *  which copies the configuration too, and the folder is then the only witness. */
export type EdrmsDropClaim = {
  environment: string; instanceKey: string; council: string | null; claimedAt: string; build: string | null;
};

/** One of the folders declared in EDRMS_DROP_ROOTS. `path` is the declared path,
 *  which the API already returns and the screen may show; nothing here ever
 *  sends one the other way. */
export type EdrmsDropRoot = {
  id: string; path: string; realPath: string | null; ok: boolean; detail: string; claim: EdrmsDropClaim | null;
};

export type EdrmsDropProfile = 'generic' | 'content_manager' | 'objective' | 'technologyone';

export type EdrmsDropConfig = {
  enabled: boolean;
  rootId: string | null;
  profile: EdrmsDropProfile;
  sidecarFormat: 'json' | 'xml' | 'none';
  manifestFormat: 'csv' | 'tsv_utf16' | 'none';
  completionMarker: boolean;
  folderLayout: 'flat' | 'by_register' | 'by_container';
  batchSize: number;
  staleAfterDays: number;
  requireAccessMapping: boolean;
  /** security marking -> what the council's EDRMS calls that access level. */
  accessControlMap: Record<string, string>;
  /** register code -> their record type, where the per-type mapping has none. */
  recordTypeMap: Record<string, string>;
  returnEnabled: boolean;
  returnTokenColumn: string;
  returnNumberColumn: string;
  returnUriColumn: string | null;
  returnChecksumColumn: string | null;
  returnErrorColumn: string | null;
  /** Do the passes run by themselves on the server's maintenance tick, or does a
   *  records officer press the button? Default true: a council that switched the
   *  adapter on meant for documents to go. */
  autoRun: boolean;
  updatedBy: string | null;
  updatedAt: string | null;
};

/** The counts, from one view so the work list and the tiles cannot disagree.
 *  `held` is a subset of `pending`: queued, and waiting on the council to say
 *  what their EDRMS calls a security marking. */
export type EdrmsSummary = {
  pending: number; written: number; captured: number; failed: number; rejected: number; skipped: number;
  stale: number; held: number;
  last_written_at: string | null; last_returned_at: string | null;
};

export type EdrmsBatch = {
  id: string; status: 'running' | 'finished' | 'refused' | 'failed';
  environment: string; rootId: string | null; rootRealPath: string | null;
  startedAt: string; finishedAt: string | null; startedBy: string | null;
  written: number; failed: number; skipped: number;
  /** bigint — a string off the wire. */
  bytes: string | number;
  manifestPath: string | null; detail: string | null;
  /** When the pass holding this batch last said it was still there. A batch at
   *  'running' with an old heartbeat is a pass whose process stopped, not a pass
   *  writing a large document — the two are indistinguishable from `startedAt`. */
  heartbeatAt: string;
  /** Set where the batch was ended by the reaper rather than by the pass that
   *  opened it: the API stopped mid-pass, and the documents it had claimed and
   *  not written were put back on the queue. */
  reapedAt: string | null;
};

export type EdrmsReturnFile = {
  id: string; fileName: string; sha256: string; byteSize: string | number | null;
  readAt: string; readBy: string | null;
  lineCount: number; matched: number; unmatched: number;
  movedTo: string | null; status: 'read' | 'partly_read' | 'unreadable' | 'ignored'; detail: string | null;
};

export type EdrmsReturnOutcome =
  'captured' | 'unknown_token' | 'already_captured' | 'checksum_mismatch' | 'rejected' | 'malformed' | 'not_written';

export type EdrmsReturnLine = {
  id: string; lineNo: number; captureToken: string | null; recordNumber: string | null;
  uri: string | null; checksum: string | null; errorText: string | null;
  outcome: EdrmsReturnOutcome; detail: string | null; rawLine: string | null; createdAt: string;
};

export type EdrmsCaptureStatus = 'pending' | 'written' | 'captured' | 'failed' | 'rejected' | 'skipped';

export type EdrmsCapture = {
  id: string; captureToken: string;
  blobTable: string; blobColumn: string; rowId: string;
  registerCode: string | null; externalContainer: string | null; title: string | null; securityMarking: string | null;
  status: EdrmsCaptureStatus; statusDetail: string | null; attempts: number; lastError: string | null;
  batchId: string | null; documentPath: string | null; sidecarPath: string | null;
  checksumSha256: string | null; byteSize: string | number | null;
  queuedAt: string; writtenAt: string | null; returnedAt: string | null;
  edrmsRecordNumber: string | null; edrmsUri: string | null;
  requeuedBy: string | null; requeuedAt: string | null;
};

/** Rule 4's work list: written into the outbox and never answered for. Carries
 *  its own sentence per row ("written 19 days ago, no answer"). */
export type EdrmsStaleCapture = EdrmsCapture & { waitedSeconds: string | number; waiting: string };

export type EdrmsDropStatus = {
  environment: { name: string; label: string; isProduction: boolean };
  enabled: boolean;
  roots: EdrmsDropRoot[];
  config: EdrmsDropConfig;
  summary: EdrmsSummary | null;
  lastBatch: EdrmsBatch | null;
  lastReturn: EdrmsReturnFile | null;
  /**
   * Whether this is actually running by itself, and when it last did.
   *
   * The adapter is argued throughout on the grounds that it is unattended, so
   * this is the sentence the screen has to be able to say. `detail` is always a
   * full sentence saying what to do next; `pausedUntil` is set only while the
   * scheduler is standing down after a refusal, so the same refusal is not
   * recorded every minute.
   */
  automatic: {
    on: boolean;
    autoRun: boolean;
    pausedUntil: string | null;
    lastPassAt: string | null;
    detail: string;
  };
  claim: { rootId: string | null; realPath: string | null; file: string; present: boolean; claim: EdrmsDropClaim | null; detail: string };
};

export type EdrmsDropPreview = {
  enabled: boolean; environment: string; profile: EdrmsDropProfile;
  folderLayout: string; sidecarFormat: string; manifestFormat: string;
  destination: { id: string; path: string; claim: EdrmsDropClaim | null } | null;
  counts: Record<string, number>;
  wouldWrite: number;
  /** Rule 3. Markings on waiting documents the council has not mapped, with how
   *  many documents each is holding up. A held document is one text box away. */
  unmappedMarkings: Array<{ marking: string; documents: number }>;
  /** The sentence a pass would refuse with, or null if it would run. */
  refusal: string | null;
  note: string;
};

export type EdrmsPassRow = {
  token: string; status: 'written' | 'failed' | 'held'; title: string | null; register: string | null;
  documentPath: string | null; bytes: number; detail: string | null;
};

export type EdrmsPassResult = {
  batchId: string | null;
  status: 'finished' | 'refused' | 'failed';
  written: number; failed: number; skipped: number; bytes: number;
  manifestPath: string | null; detail: string; rows: EdrmsPassRow[];
};

export type EdrmsReturnFileReport = {
  fileName: string; sha256: string; byteSize: number;
  status: 'read' | 'partly_read' | 'unreadable' | 'ignored';
  detail: string; lineCount: number; matched: number; unmatched: number;
  movedTo: string | null; returnFileId: string | null;
  /** outcome -> how many lines, so "3 rejected, 1 unknown token" needs no
   *  second request. */
  outcomes: Partial<Record<EdrmsReturnOutcome, number>>;
};

export type EdrmsReturnReadResult = {
  refused: boolean; detail: string; environment: string; rootId: string | null;
  files: EdrmsReturnFileReport[]; matched: number; unmatched: number;
};

export type EdrmsQueuePage = {
  rows: EdrmsCapture[];
  limit: number;
  /** Null on the last page. Hand it straight back as `cursor`. */
  nextCursor: string | null;
};

export type EdrmsBulkResult = {
  requeued?: number; skipped?: number;
  refused: Array<{ id: string; captureToken?: string; status?: EdrmsCaptureStatus; detail: string }>;
  detail: string;
};

export type EdrmsDocumentHistory = {
  captures: EdrmsCapture[];
  returnLines: Array<EdrmsReturnLine & { returnFileId: string; fileName: string; readAt: string }>;
  metadata: {
    custodian: string; edrmsRecordNumber: string | null; edrmsUri: string | null; edrmsCapturedAt: string | null;
    title: string | null; registerCode: string | null; externalContainer: string | null;
  } | null;
  detail: string;
};

/** The live Content Manager connector (CRM-11, migration 0454). */
export const cmLive = {
  status: (): Promise<any> => req('/api/edrms/cm'),
  saveConfig: (b: any): Promise<any> => req('/api/edrms/cm/config', { method: 'PUT', body: JSON.stringify(b) }),
  saveMapping: (kind: string, b: any): Promise<any> => req(`/api/edrms/cm/mappings/${encodeURIComponent(kind)}`, { method: 'PUT', body: JSON.stringify(b) }),
  deleteMapping: (kind: string): Promise<any> => req(`/api/edrms/cm/mappings/${encodeURIComponent(kind)}`, { method: 'DELETE' }),
  test: (): Promise<{ ok: boolean; detail: string }> => req('/api/edrms/cm/test', { method: 'POST', body: '{}' }),
  run: (): Promise<any> => req('/api/edrms/cm/run', { method: 'POST', body: '{}' }),
  enqueue: (b: any = {}): Promise<any> => req('/api/edrms/cm/enqueue', { method: 'POST', body: JSON.stringify(b) }),
  queue: (): Promise<any> => req('/api/edrms/cm/queue'),
  requeue: (ids: string[]): Promise<any> => req('/api/edrms/cm/requeue', { method: 'POST', body: JSON.stringify({ ids }) }),
  related: (kind: string, id: string, q?: string): Promise<any> =>
    req(`/api/edrms/cm/related?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  /** Opened through iConciergeCRM, which checks the record's security level first. */
  async open(kind: string, uri: string, fileName: string) {
    const res = await fetch(`${API_BASE}/api/edrms/cm/records/${encodeURIComponent(uri)}/document?kind=${encodeURIComponent(kind)}`, { headers: buildHeaders() });
    if (!res.ok) { let m = ''; try { m = (await res.json())?.message; } catch { /* not JSON */ } throw new Error(m || `Content Manager did not return the document (HTTP ${res.status}).`); }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = fileName || 'document'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },
};

export const edrmsDrop = {
  /** Everything the screen opens with: the configuration, the declared folders,
   *  who claims the chosen one, and the counts. */
  status: (): Promise<EdrmsDropStatus> => req('/api/edrms/drop'),
  /** A PATCH in all but name — the API COALESCEs every field, so sending three
   *  fields does not blank the other twelve. */
  saveConfig: (patch: Partial<EdrmsDropConfig>): Promise<EdrmsDropConfig> =>
    req('/api/edrms/drop/config', { method: 'PUT', body: JSON.stringify(patch) }),
  /** The dry run. Writes nothing — not a file, not a batch row, and deliberately
   *  not a claim on the folder either. */
  preview: (): Promise<EdrmsDropPreview> => req('/api/edrms/drop/preview'),
  /** One pass. Safe to press twice: the writer takes its work FOR UPDATE SKIP
   *  LOCKED, so two passes divide the queue rather than writing one document
   *  into the outbox twice. */
  run: (limit?: number | null): Promise<EdrmsPassResult> =>
    req('/api/edrms/drop/run', { method: 'POST', body: JSON.stringify({ limit: limit ?? null }) }),
  /** The documents described BEFORE this was switched on. The trigger on the
   *  records register queues everything from now on and nothing that is already
   *  there, which on a twenty-year corpus is all of it. Bounded and repeatable. */
  enqueueBacklog: (scope: { registers?: string[]; from?: string | null; to?: string | null; limit?: number | null } = {}):
    Promise<{ queued: number; alreadyOpen: number; alreadyCaptured: number; held: number }> =>
    req('/api/edrms/drop/enqueue', { method: 'POST', body: JSON.stringify(scope) }),
  /** Read whatever the council's ingestion has left in the return folder. This
   *  is where custody passes, so it is a write — and it answers `refused: true`
   *  with a sentence rather than throwing. */
  readReturns: (): Promise<EdrmsReturnReadResult> => req('/api/edrms/drop/returns', { method: 'POST', body: '{}' }),
  /** `held` is rule 3's work list and is NOT a status — a held document IS
   *  pending, waiting on a security marking nobody has mapped yet. It is sent
   *  only when it is being asked about, because absent and false are different
   *  questions: false means "waiting, and not held". */
  queue: (q: { status?: string; register?: string; q?: string; limit?: number; cursor?: string | null;
               held?: boolean | null } = {}): Promise<EdrmsQueuePage> => {
    const p = new URLSearchParams();
    if (q.status && q.status !== 'all') p.set('status', q.status);
    if (q.register) p.set('register', q.register);
    if (q.q) p.set('q', q.q);
    if (q.limit) p.set('limit', String(q.limit));
    if (q.cursor) p.set('cursor', q.cursor);
    if (q.held === true || q.held === false) p.set('held', String(q.held));
    const s = p.toString();
    return req(`/api/edrms/drop/queue${s ? `?${s}` : ''}`);
  },
  /** `count` is the WHOLE backlog, counted in the database, and `shown` is how many
   *  of the oldest came back in `rows`. They used to be one number (`rows.length`
   *  over a query ending LIMIT 500), which the screen prints as its headline
   *  figure — so a month-long ingestion outage with three thousand documents stuck
   *  in the outbox read as 500. `count` is null when the count itself could not be
   *  taken; `truncated` is the endpoint's own answer to "is this short?", taken
   *  from asking for one row more than the cap. */
  stale: (): Promise<{
    staleAfterDays: number | null; count: number | null; shown: number; cap: number;
    truncated: boolean; rows: EdrmsStaleCapture[]; detail: string;
  }> => req('/api/edrms/drop/stale'),
  /** Failed or rejected -> pending. Refused per row, never per call: nineteen of
   *  twenty go back on the queue and the twentieth says why it did not. */
  requeue: (ids: string[]): Promise<EdrmsBulkResult> =>
    req('/api/edrms/drop/requeue', { method: 'POST', body: JSON.stringify({ ids }) }),
  /** Off the queue, with a reason. The API refuses an empty one — a skipped
   *  document with nothing beside it is indistinguishable at audit from one that
   *  was quietly lost. */
  skip: (ids: string[], reason: string): Promise<EdrmsBulkResult> =>
    req('/api/edrms/drop/skip', { method: 'POST', body: JSON.stringify({ ids, reason }) }),
  batches: (limit?: number): Promise<{ rows: EdrmsBatch[]; limit: number }> =>
    req(`/api/edrms/drop/batches${limit ? `?limit=${limit}` : ''}`),
  returnsHistory: (limit?: number): Promise<{ rows: EdrmsReturnFile[]; limit: number }> =>
    req(`/api/edrms/drop/returns/history${limit ? `?limit=${limit}` : ''}`),
  returnLines: (id: string): Promise<{ file: EdrmsReturnFile | null; lines: EdrmsReturnLine[] }> =>
    req(`/api/edrms/drop/returns/${id}/lines`),
  /** "What happened to this document" — the Records tab's question, asked with
   *  the same (table, column, row) triple everything else in the product uses. */
  forDocument: (blobTable: string, blobColumn: string, rowId: string): Promise<EdrmsDocumentHistory> => {
    const p = new URLSearchParams({ blobTable, blobColumn, rowId });
    return req(`/api/edrms/drop/document?${p.toString()}`);
  },
};

/* ---------------------------------------------------------------------------
 * Administration → Encryption & Attachment Storage.
 *
 * Eight routes over two controllers, one screen, and one permission
 * (`admin.users`) because it is one blast radius: the key that seals the
 * council's five stored credentials is the key that seals every photograph a
 * resident ever sent in.
 *
 * THREE THINGS THIS CLIENT MUST NOT LET THE SCREEN BLUR.
 *
 * A FINGERPRINT IS NOT A KEY. `keyring.activeKeyId` is a 12-hex identifier. It
 * answers "is this the same key as that server's?" and nothing else, and no
 * route here ever returns key material or a plaintext.
 *
 * A BATCH IS NOT THE JOB. `encrypt` and `relocate` each convert at most `limit`
 * files and answer with `remaining`. A batch that succeeded says nothing about
 * whether the work is finished: only `remaining === 0` says that, and a screen
 * that reports "done" on a successful batch is reporting the wrong thing.
 *
 * A REFUSAL IS A RESULT. Encryption switched off, no external store configured,
 * a share that fails its write-and-read-back probe: each answers 200 with
 * `ok: false` and a sentence, so they are typed to say so rather than rejecting.
 *
 * And the two `storage/check` routes are DIFFERENT SHAPES on purpose. The POST
 * returns the sweep that just ran; the GET returns the row that recorded the
 * last one, which has `ranAt` instead of `reachable`/`message` and folds the
 * message into `note`. See AttachmentStoreCheckRecord below.
 * ------------------------------------------------------------------------- */

/** Where a council's attachment bytes live. */
export type StorageKind = 'database' | 'filesystem' | 'object_store';

/** The keyring this server loaded, as a fingerprint and a count. Never a key. */
export type KeyringStatus = {
  activeKeyId: string | null;
  keyCount: number;
  /** 'keyring file' or the name of the environment variable it came from. */
  source: string;
  path: string | null;
  error: string | null;
};

/** One of the protected values, and whether THIS server can read it. A restored
 *  backup on a new machine has the ciphertext and not the key. */
export type SecretHealthItem = {
  key: string;
  label: string;
  stored: boolean;
  readable: boolean;
  detail: string | null;
};

export type SecretHealth = {
  /** 'legacy' means migration 0195 has not run and the values are in clear text. */
  mode: 'done' | 'legacy' | string;
  key: KeyringStatus;
  secrets: SecretHealthItem[];
};

export type SecretRotateResult = {
  ok: boolean;
  message: string;
  keyId?: string;
  previous?: string | null;
  resealed?: number;
  /** Values that could not be read and were left alone, never overwritten. */
  failed?: number;
  by?: string | null;
};

/** One blob column's conversion, per table. `error` is a table this install
 *  never migrated, which is not a fault worth failing a status page over. */
export type AttachmentEncryptionColumn = {
  table: string;
  column: string;
  label: string;
  total?: number;
  sealed?: number;
  /** Sealed, but under a key that is no longer the active one. */
  underOldKey?: number;
  notEncrypted?: number;
  externalTotal?: number;
  externalSealed?: number;
  error?: string;
};

export type AttachmentEncryptionStatus = {
  /** Is ATTACHMENT_ENCRYPTION actually on for new uploads? */
  enabled: boolean;
  activeKeyId: string | null;
  keyring: KeyringStatus;
  columns: AttachmentEncryptionColumn[];
  /** Files not yet sealed under the active key. Zero is the only word for done. */
  pending: number;
  externalFiles: number;
  sweep: {
    lastKeyId?: string | null; sealedTotal?: number | string | null;
    lastRunAt?: string | null; lastRunSealed?: number | null; completedAt?: string | null;
  };
  message: string;
};

export type AttachmentEncryptResult = {
  ok: boolean;
  message: string;
  sealed?: number;
  skipped?: number;
  remaining?: number;
  keyId?: string;
  /** Files that could not be opened. They were counted and SKIPPED, never
   *  overwritten: a file sealed under a lost key is evidence, not rubbish. */
  unreadable?: string[];
};

export type AttachmentStorageColumn = {
  table: string;
  column: string;
  label: string;
  inDatabase?: number;
  onFilesystem?: number;
  inObjectStore?: number;
  databaseBytes?: number;
  error?: string;
};

/** A real write and read back, not a directory stat: a share gone read-only, a
 *  bucket whose credentials were rotated and a full disk all pass a stat. */
export type StoreProbe = { ok: boolean; kind: StorageKind; location: string | null; detail: string };

/** One disagreement between the database and the file store, with what to do
 *  about it. `advice` is the API's own words and belongs on the screen. */
export type AttachmentCheckFinding = {
  kind: 'missing' | 'orphan' | 'mismatch';
  table?: string;
  column?: string;
  rowId?: string;
  key: string;
  detail: string;
  advice: string;
};

/** The sweep that has just run. */
export type AttachmentStoreCheck = {
  ok: boolean;
  /** False means nothing could be checked. It is NOT a report of missing files. */
  reachable: boolean;
  store: { kind: StorageKind; location: string | null };
  rowsExternal: number;
  rowsChecked: number;
  missing: number;
  orphans: number;
  mismatches: number;
  orphansChecked: boolean;
  findings: AttachmentCheckFinding[];
  message: string;
  note: string | null;
};

/** The RECORDED last sweep, which is a different shape: a row, not a run. No
 *  `reachable` and no `message` (it is folded into `note`), and `ranAt` says
 *  when. Null where nothing has ever been checked. */
export type AttachmentStoreCheckRecord = {
  ranAt: string | null;
  storeKind: StorageKind | null;
  storeLocation: string | null;
  rowsChecked: number;
  rowsExternal: number;
  missing: number;
  orphans: number;
  mismatches: number;
  orphansChecked: boolean;
  ok: boolean;
  findings: AttachmentCheckFinding[] | null;
  note: string | null;
};

export type AttachmentStorageStatus = {
  /** What this instance is configured to use for NEW uploads. */
  configured: StorageKind;
  location: string | null;
  columns: AttachmentStorageColumn[];
  inDatabase: number;
  external: number;
  databaseBytes: number;
  /** Why thumbnails stay in the database in every mode. */
  thumbnails: string;
  relocation: {
    lastDirection?: 'external' | 'database' | null; lastTarget?: string | null; lastLocation?: string | null;
    movedTotal?: number | string | null; bytesTotal?: number | string | null; lastRunAt?: string | null;
    lastRunMoved?: number | null; lastRunFailed?: number | null; lastError?: string | null; completedAt?: string | null;
  };
  message: string;
  reachable: boolean;
  probe: StoreProbe;
  lastCheck: AttachmentStoreCheckRecord | null;
};

export type AttachmentRelocateResult = {
  ok: boolean;
  direction: 'external' | 'database';
  moved: number;
  failed: number;
  remaining: number;
  bytes?: number;
  target?: { kind: StorageKind; location: string | null };
  /** Files left exactly where they were, every one still readable. */
  failures?: Array<{ where: string; id: string; problem: string }>;
  message: string;
};

export const encryptionAdmin = {
  /** The five stored credentials, and whether THIS server can read each one. */
  secrets: (): Promise<SecretHealth> => req('/api/admin/secrets'),
  /** Mints a new key, keeps the old one for reading, re-seals every stored
   *  secret. The typed word is the API's own requirement, not decoration. */
  rotate: (): Promise<SecretRotateResult> =>
    req('/api/admin/secrets/rotate', { method: 'POST', body: JSON.stringify({ confirm: 'ROTATE' }) }),

  /** Is encryption on, how much is converted, is anything sealed under a lost key. */
  attachmentEncryption: (): Promise<AttachmentEncryptionStatus> => req('/api/admin/attachments/encryption'),
  /** ONE bounded batch. Read `remaining`, not `ok`, to know whether to stop.
   *  `limit` is clamped to 1..2000 by the server. */
  encryptBatch: (limit = 200): Promise<AttachmentEncryptResult> =>
    req('/api/admin/attachments/encrypt', { method: 'POST', body: JSON.stringify({ limit }) }),

  /** Storage mode, per-table counts, the reachability probe, and the row that
   *  recorded the last consistency check. */
  storage: (): Promise<AttachmentStorageStatus> => req('/api/admin/attachments/storage'),
  /** ONE bounded batch, either direction. Every batch leaves every file
   *  readable, which is what makes stopping free. */
  relocateBatch: (direction: 'external' | 'database', limit = 200): Promise<AttachmentRelocateResult> =>
    req('/api/admin/attachments/relocate', { method: 'POST', body: JSON.stringify({ direction, limit }) }),

  /** The last recorded sweep, without re-running it. Null where none has run. */
  lastStoreCheck: (): Promise<AttachmentStoreCheckRecord | null> => req('/api/admin/attachments/storage/check'),
  /** Run one now. Every probe is a stat or a HEAD, so nothing is downloaded. */
  runStoreCheck: (opts: { limit?: number; orphans?: boolean } = {}): Promise<AttachmentStoreCheck> =>
    req('/api/admin/attachments/storage/check', {
      method: 'POST',
      body: JSON.stringify({ limit: opts.limit ?? 500, orphans: opts.orphans !== false }),
    }),
};

// download a CSV export (fetch with header, then save as a file)
/** An audit-trail CSV (the enquiry or a formatted report). The server records
 *  the export against the signed-in officer before it answers. */
/** The root cause report of an incident, saved as a text file (WF-H2). */
export async function downloadResponseTimesReport(month: string) {
  const res = await fetch(`${API_BASE}/api/ops/response-times/report?month=${encodeURIComponent(month)}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `The report could not be made (${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = `iConciergeCRM response times ${month}.txt`; a.click();
  URL.revokeObjectURL(url);
}

/** A rates report as at a day, as Excel, PDF or CSV (M06 WP01.14). */
export async function downloadRatesReport(key: string, asAt: string, format: 'xlsx' | 'docx' | 'pdf' | 'csv', title: string) {
  const res = await fetch(`${API_BASE}/api/rates/report-library/${encodeURIComponent(key)}?asAt=${encodeURIComponent(asAt)}&format=${format}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `The report could not be made (${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = `${title} as at ${asAt}.${format}`; a.click();
  URL.revokeObjectURL(url);
}

export async function downloadIncidentReport(id: number, reference: string) {
  const res = await fetch(`${API_BASE}/api/ops/incidents/${id}/report`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `The report could not be made (${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = `${reference} root cause report.txt`; a.click();
  URL.revokeObjectURL(url);
}

/** The information breach register (WP18.08). */
export const breaches = {
  options: (): Promise<any> => req('/api/privacy/breaches/options'),
  list: (): Promise<any> => req('/api/privacy/breaches'),
  get: (id: string): Promise<any> => req(`/api/privacy/breaches/${id}`),
  create: (b: any): Promise<any> => req('/api/privacy/breaches', { method: 'POST', body: JSON.stringify(b) }),
  update: (id: string, b: any): Promise<any> => req(`/api/privacy/breaches/${id}`, { method: 'PATCH', body: JSON.stringify(b) }),
};
export async function downloadBreachStatement(id: string, reference: string) {
  const res = await fetch(`${API_BASE}/api/privacy/breaches/${id}/statement`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `The statement could not be made (${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = `${reference} breach statement.txt`; a.click();
  URL.revokeObjectURL(url);
}

/** The Civica Authority migration kit (CRM-14). */
export const civicaAuthority = {
  spec: (): Promise<any> => req('/api/migration/civica-authority/spec'),
  sample: (): Promise<{ files: Record<string, string>; typeMap: Record<string, string> }> => req('/api/migration/civica-authority/sample'),
  preview: (b: any): Promise<any> => req('/api/migration/civica-authority/preview', { method: 'POST', body: JSON.stringify(b) }),
  load: (b: any): Promise<any> => req('/api/migration/civica-authority/load', { method: 'POST', body: JSON.stringify(b) }),
};
export async function downloadCivicaFile(key: string, sample: boolean) {
  const res = await fetch(`${API_BASE}/api/migration/civica-authority/files/${encodeURIComponent(key)}${sample ? '?sample=1' : ''}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `The file could not be made (${res.status})`);
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || `${key}.csv`;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = sample ? name.replace(/\.csv$/i, ' (sample).csv') : name; a.click();
  URL.revokeObjectURL(url);
}

/** Build 61 (Changes v21): every Set Up Your Council step's export in one zip, in load order. */
export async function downloadMigrationPackage(): Promise<{ steps: number; rows: number; problems: number }> {
  const res = await fetch(`${API_BASE}/api/migration/export-package`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `The package could not be made (${res.status})`);
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'iConciergeCRM data migration package.zip';
  const info = { steps: Number(res.headers.get('X-Step-Count') || 0), rows: Number(res.headers.get('X-Row-Count') || 0), problems: Number(res.headers.get('X-Problem-Count') || 0) };
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
  return info;
}

/** How this council's card payments are entered: on its own form, or on the bank's page (BR-14). */
export function cardEntry(): Promise<{ capture: string; hosted: boolean; gatewayCode: string | null; name: string | null; mode: string | null }> { return req('/api/payments/card-entry'); }

/** User manuals and FAQs shipped with this build (WP18.07). */
export function manualsList(): Promise<any[]> { return req('/api/manuals'); }
export function manualGet(key: string): Promise<any> { return req(`/api/manuals/${encodeURIComponent(key)}`); }
export function manualsSearch(q: string): Promise<any[]> { return req(`/api/manuals/search?${new URLSearchParams({ q }).toString()}`); }

/** Drill-down from a summary figure to its transactions (WP18.01, WP18.06). */
export function drillMeasures(): Promise<any[]> { return req('/api/drill'); }
export function drillInto(measure: string, q: Record<string, string>): Promise<any> {
  return req(`/api/drill/${encodeURIComponent(measure)}?${new URLSearchParams(q).toString()}`);
}
export async function downloadDrillCsv(measure: string, q: Record<string, string>, fileName: string) {
  const res = await fetch(`${API_BASE}/api/drill/${encodeURIComponent(measure)}/csv?${new URLSearchParams(q).toString()}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `The export failed (${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = fileName; a.click();
  URL.revokeObjectURL(url);
}

export async function downloadAuditCsv(path: string, q: Record<string, string>, fileName: string) {
  const res = await fetch(`${API_BASE}/api/audit-trail/${path}?${new URLSearchParams(q).toString()}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `The export failed (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = fileName; a.click();
  URL.revokeObjectURL(url);
}

/** A penalty notice file (the Registry lodgement file, the listing) or a
 *  printable notice, fetched with the officer's sign-in. */
export async function fetchInfFile(path: string, q: Record<string, string> = {}): Promise<Blob> {
  const res = await fetch(`${API_BASE}/api/infringements/stages/${path}?${new URLSearchParams(q).toString()}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `That could not be produced (${res.status})`);
  return res.blob();
}

/** A prosecution document (court attendance notice, statement of facts), as HTML. */
export async function fetchProsecutionDoc(id: string, kind: string): Promise<string> {
  const res = await fetch(`${API_BASE}/api/infringements/prosecutions/${id}/documents/${kind}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `That could not be produced (${res.status})`);
  return res.text();
}

/** A real rate notice drawn with the wording being edited (12 November). */
export async function previewRateNoticeTemplate(template: any): Promise<string> {
  const res = await fetch(`${API_BASE}/api/rates/notice-template/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) }, body: JSON.stringify({ template }) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `The preview could not be drawn (${res.status})`);
  return res.text();
}

/** A firebreak notice from a failed inspection (WP13.16), fetched with the
 *  staff token so it can be opened in a new tab and printed. */
export async function fetchFirebreakNotice(id: string): Promise<string> {
  const res = await fetch(`${API_BASE}/api/ranger/inspections/${id}/notice`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `That could not be produced (${res.status})`);
  return res.text();
}

/** WF-B14: the award scenario results as a page to print and sign. */
export async function fetchScenarioReport(): Promise<string> {
  const res = await fetch(`${API_BASE}/api/payroll/engine/scenarios/report`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `That could not be produced (${res.status})`);
  return res.text();
}

/** WF-G5: the labour and plant costing file for finance. */
export async function fetchLabourPlantCsv(q: Record<string, string>): Promise<Blob> {
  const res = await fetch(`${API_BASE}/api/jobs/reports/labour-plant.csv?${new URLSearchParams(q).toString()}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `That could not be produced (${res.status})`);
  return res.blob();
}

/** A printable HTML page from the API, fetched with the officer's sign-in. */
export async function fetchText(path: string, init: { method?: string; body?: string } = {}): Promise<string> {
  const res = await fetch(`${API_BASE}${path}`, { method: init.method || 'GET', body: init.body, headers: { 'X-Council-Code': COUNCIL, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `That could not be opened (${res.status})`);
  return res.text();
}

/** WF-G6: the audit closure evidence pack, to print for internal audit. */
export async function fetchAuditPack(from: string, to: string): Promise<string> {
  const res = await fetch(`${API_BASE}/api/payroll/reports/audit-pack.html?${new URLSearchParams({ from, to }).toString()}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `That could not be produced (${res.status})`);
  return res.text();
}

/** A printable venue event document (event order, run sheet), fetched with
 *  the officer's sign-in. */
export async function fetchVenueEventHtml(path: string): Promise<string> {
  const res = await fetch(`${API_BASE}/api/venue/events/${path}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `That could not be opened (${res.status})`);
  return res.text();
}

/** A statutory report as a printable page or a file, with the officer's sign-in. */
export async function fetchStatutory(path: string, q: Record<string, string> = {}): Promise<Blob> {
  const res = await fetch(`${API_BASE}/api/finance/statutory/${path}?${new URLSearchParams(q).toString()}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `That could not be produced (${res.status})`);
  return res.blob();
}

export async function downloadCsv(viewCode: string, filters: Record<string, string>, fileName: string) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) p.set(`f_${k}`, v);
  const res = await fetch(`${API_BASE}/api/grid/${viewCode}/export.csv?${p.toString()}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = fileName; a.click();
  URL.revokeObjectURL(url);
}

/* ---------------------------------------------------------------------------
 * A COMMUNICATION, AND THE MESSAGE BEHIND IT.
 *
 * `hasSentCopy` and the two outcome fields come back ON the timeline row rather
 * than from a call per entry, and that is the point: an officer scanning a
 * resident's correspondence is looking for two things at once — which of these
 * can I open and read as the resident got it, and did any of them fail. Read from
 * two places those answers can disagree, and the timeline saying an email went out
 * beside a deliveries screen saying it never did is precisely the disagreement
 * somebody rings up about.
 * ------------------------------------------------------------------------- */
export interface CommunicationRow {
  id: string; kind: string; direction: string; subject: string; body: string;
  occurredAt: string; createdAt?: string; createdBy?: string;
  /** True when migration 0276's archive holds the actual message. False for
   *  everything logged by a person, for an SMS, and for every email sent by a
   *  build older than that. */
  hasSentCopy?: boolean;
  /** 'sent' | 'failed' — what the mail server said when it was handed this
   *  message. Null when there is no sent copy. */
  sendOutcome?: string | null;
  /** Set once the archive retention has disposed of the copy. */
  sentCopyDisposedAt?: string | null;
  /** The notification delivery's own status where this email or text came from the
   *  fan-out: queued, delivered, simulated, failed, skipped or withheld. */
  deliveryStatus?: string | null;
  deliveryError?: string | null;
}

/**
 * The archived message.
 *
 * `html` is the body EXACTLY as it was sent, and the staff app renders it inside
 * `<iframe sandbox="">` — never with `URL.createObjectURL`, which would run the
 * document at this app's own origin where the session token lives. See the note
 * in CommunicationsPanel.tsx.
 *
 * `fidelityNote` is the sentence the screen must print. The archive holds the
 * parts the mail server was handed and not the raw file it built from them, and a
 * council answering a complaint has to know which of those it is looking at.
 */
export interface SentMessage {
  id: string;
  channel: string;
  provider: string;
  outcome: 'sent' | 'failed' | string;
  error?: string | null;
  subject?: string | null;
  fromName?: string | null;
  fromEmail?: string | null;
  toAddress?: string | null;
  messageId?: string | null;
  eventKey?: string | null;
  templateName?: string | null;
  templateUpdatedAt?: string | null;
  fidelity: string;
  fidelityNote?: string | null;
  attemptedAt: string;
  sentAt?: string | null;
  disposedAt?: string | null;
  html?: string | null;
  htmlBytes?: number | null;
  text?: string | null;
  textBytes?: number | null;
  deliveryStatus?: string | null;
  deliveryError?: string | null;
  deliverySentAt?: string | null;
  deliveryChannel?: string | null;
  attachments: Array<{
    id: string; ordinal: number; filename?: string | null; contentType?: string | null;
    byteLength: number; sha256?: string | null; cid?: string | null;
    held: boolean; omittedReason?: string | null;
  }>;
}

/**
 * Save one attachment of an archived message.
 *
 * Fetched and saved with `a.download`, which is a SAVE and never a navigation:
 * the bytes are never opened as a document at this app's origin. The API serves
 * it with `inertFileHeaders` besides — Content-Disposition: attachment, nosniff,
 * and a CSP of `default-src 'none'; sandbox` on the response itself — so the file
 * is inert however it is later opened.
 */
export async function downloadSentAttachment(communicationId: string, attachmentId: string, fileName: string) {
  const res = await fetch(`${API_BASE}/api/communications/${communicationId}/message/attachments/${attachmentId}`, { headers: buildHeaders() });
  if (!res.ok) throw new Error((await res.text()) || `Could not download the attachment (HTTP ${res.status}).`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = fileName || 'attachment'; a.click();
  URL.revokeObjectURL(url);
}

export interface Column { code: string; label: string; dataType: string; filterable: boolean; sortable: boolean; emptyText?: string | null; }
export interface RowAction { code: string; label: string; icon?: string; permission?: string; future?: boolean; module?: string; moduleLabel?: string; }
export interface ImportResult { entity: string; total: number; created: number; updated?: number; failed: number; errors: Array<{ row: number; message: string }>; }
export interface Sequence { code: string; name: string; prefix: string; suffix: string; nextValue: number; incrementBy: number; minDigits: number; resetScope: string | null; preview: string; }
export interface GridResponse {
  view: { code: string; name: string; rowActions: RowAction[] };
  columns: Column[]; rows: Record<string, any>[];
  page: number; pageSize: number; total: number; totalPages: number;
}
export interface FieldDef {
  code: string; dataType: string; storageKind: string; formLabel: string; queryLabel: string | null;
  fieldGroup: string | null; mandatory: boolean; readonly: boolean; visible: boolean; displayOrder: number;
  initialValue: string | null; format: string | null; formatError: string | null; emptyText: string | null; hint: string | null;
  inputMask: string | null; validationRegex: string | null; validationError: string | null;
  minValue: number | null; maxValue: number | null; minLength: number | null; maxLength: number | null;
  lookupSetCode: string | null; isCustom: boolean; autoIncrement: boolean;
  calculated?: boolean; calculationExpression?: string | null; inGrid?: boolean;
}

export interface MapConfig { provider: 'osm' | 'google'; googleApiKey: string; defaultCenter: { lat: number; lng: number }; defaultZoom: number; addressTypeahead: { useRegister: boolean; useGooglePlaces: boolean }; }
/** One switchable module, as the API describes it. Every field but `key` and
 *  `side` is for a person to read, and `alsoOff` is the warning itself: what is
 *  on today and would be off the moment this switch was turned off, computed by
 *  the server from the same graph that enforces it. */
export interface ModuleSwitchRow {
  key: string;
  side: 'staff' | 'resident';
  label: string;
  blurb: string;
  alwaysOn: boolean;
  /** What a resident sees it called, when that differs from `label`. Null when
   *  the two already agree, and on every staff row. */
  shownAs: string | null;
  /** Menu entries this one switch governs. Staff rows only. */
  covers: string[];
  /** What the administrator set. */
  switchedOn: boolean;
  /** What is true once dependencies are settled. */
  on: boolean;
  /** Named modules that are holding this one off despite its own switch. */
  offBecause: string[];
  /** Named modules that would go off with this one. */
  alsoOff: string[];
  /** What this module cannot work without. */
  needs: string[];
  /** WHERE it is offered in the resident app. Presentation only: a module shown
   *  in the menu and not on the home screen is fully usable. Staff rows always
   *  carry both, because the staff app has one menu and no tiles to choose. */
  placement: { home: boolean; menu: boolean };
  /** On, but in neither place, so a resident cannot reach it. */
  unreachable: boolean;
}
/** A part of the resident app that can be shown or hidden on the home screen
 *  but is NOT a module: it has no screen of its own and hiding it closes no
 *  door. The bin-days card is the first of them. */
export interface ModulePlacementExtra {
  key: string; label: string; blurb: string; placement: { home: boolean; menu: boolean };
}
export interface ModuleSwitchOverview {
  staff: ModuleSwitchRow[]; resident: ModuleSwitchRow[]; extras?: ModulePlacementExtra[];
}
export type ModulePlacementMap = Record<string, { home: boolean; menu: boolean }>;

/** Counts only. There is no per-resident shape here because there is no
 *  per-resident row behind it — see db/migrations/0210_resident_app_reach.sql. */
export interface ResidentAppReach {
  days: number;
  platforms: Array<{ platform: 'ios' | 'android' | 'other'; installed: number; browser: number; from: string | null; to: string | null }>;
}
export interface AuspostValidation { status: 'valid' | 'invalid' | 'unconfigured'; provider: string; dpid?: string; canonical?: string; barcode?: string; fcc?: string; error?: string; note?: string; }

/** The council's own identity — its name, and the contact block that the rates
 *  notice, the apportionment certificate and the receipts actually print. The
 *  field list mirrors what those generators interpolate; nothing is decorative. */
/** The council's menu layout: per heading (and per `heading:sub heading`), the
 *  name it is given, its place in the order, and whether it is hidden. */
export type MenuLayoutEntry = { label?: string; order?: number; hidden?: boolean; icon?: string };
export type MenuLayout = { sections?: Record<string, MenuLayoutEntry>; groups?: Record<string, MenuLayoutEntry>; items?: Record<string, MenuLayoutEntry> };

export type CouncilIdentity = {
  name: string; jurisdiction: string; timezone: string;
  abn: string; correspondence: string[]; phone: string; email: string; website: string;
  payUrl: string; cardPhone: string; bpayBillerCode: string;
  changeAddressUrl: string; customerServiceUrl: string;
};

/** Whether the tenant key can still be set, and — when it cannot — what it is
 *  bound to. `settable` is false for every council that has started work, which
 *  is the normal answer and not an error. */
export type CouncilCodeStatus = {
  code: string; settable: boolean; blockers: string[]; boundTo: string[]; afterChange: string[];
};

/** An uploaded council logo, without its bytes. */
export type CouncilLogoFile = {
  fileName: string; contentType: string; byteSize: number;
  version: number; checksum: string; updatedAt: string | null;
};

/**
 * What the API believes this council's brand to be.
 *
 * Deliberately the SAME shape from the SAME endpoint a signed-out sign-in screen
 * reads, so a council officer looking at the Brand tab is looking at the
 * identical answer the apps and the rate notices will get, rather than at a
 * staff-only view that could quietly differ from it.
 *
 * `colour` is what will be painted; `requested` is what was typed. They differ
 * when `corrected` is true, and the screen shows both. `set` distinguishes "this
 * council chose the shipped teal" from "this council has chosen nothing".
 */
export type CouncilBrand = {
  colour: string;
  requested: string | null;
  corrected: boolean;
  set: boolean;
  tokens: Record<string, string>;
  councilName: string;
  shortName: string | null;
  /** The council's line at the foot of the staff menu, or null for the product's own. */
  copyright?: string | null;
  poweredBy?: boolean;
  /** The brand.json fallback file name, when an install has one. */
  logo: string | null;
  /** Where an uploaded logo is served from, relative to the API, or null. */
  logoUrl: string | null;
  /** The uploaded logo's name, type, size and date — never its bytes. */
  logoFile: CouncilLogoFile | null;
};

export type EmailSettings = {
  enabled: boolean; provider: 'smtp' | 'graph';
  host: string; port: number; secure: boolean; user: string;
  tenantId: string; clientId: string; senderUpn: string;
  graphLoginBase?: string; graphApiBase?: string;
  fromName: string; fromEmail: string;
  hasPassword: boolean; hasClientSecret: boolean;
};

/**
 * One employee's whole record, as returned by `GET /api/org/employees/:id`.
 *
 * This is the only shape in the client that carries `superFund`, because it is
 * the only route that discloses it. The staff register (`orgPeople`) returns
 * everything else on this type and deliberately not that, so the two are kept
 * as separate shapes rather than one optional field: a screen that wants the
 * fund has to have asked the route that is allowed to give it.
 */
export type OrgEmployeeRecord = {
  id: string;
  employeeNumber: string;
  firstName: string | null;
  lastName: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  status: string;
  isFirstAider: boolean | null;
  superFund: string | null;
  startDate: string | null;
  terminationDate: string | null;
  positionId: string | null;
  positionTitle: string | null;
  /* ---- How this person is paid (migration 0291) ---------------------------
     `bankAccountMasked` is the last three digits and nothing else: the full
     number stays on the server, where the bank file is built. So this field is
     never sent back on a save — typing a new number replaces it, and leaving
     the box alone keeps what is stored. */
  payBasis?: 'timesheet' | 'salary' | null;
  annualSalary?: number | string | null;
  bankBsb?: string | null;
  bankAccountName?: string | null;
  bankAccountMasked?: string | null;
};

/* ---- Bulk editing the request-type catalogue -------------------------------
 * The four things Manage Request Types can set across many types at once. Each
 * is one column on `sr_request_type`, written on its own, so a bulk change can
 * never clobber a colleague's edit to a field nobody asked about. */
export type SrTypeBulkField = 'isPublic' | 'isActive' | 'actionGroupId' | 'slaMinutes' | 'responsibleOfficerId';
export type SrTypeBulkValue = boolean | string | number | null;
export type SrTypeBulkOutcome = {
  id: string; code: string; name: string;
  /** False when the type already read that way. Not a change, and not counted. */
  changed: boolean;
  /** Requests lodged against this type that are neither finalised nor deleted. */
  openRequests: number;
  /** What this change means for THIS type, in a sentence. */
  detail: string;
};
export type SrTypeBulkResult = {
  field: SrTypeBulkField;
  value: SrTypeBulkValue;
  /** False for a preview, which writes nothing. */
  applied: boolean;
  changed: number;
  unchanged: number;
  /** Open requests across the types that would change, or did. */
  openRequests: number;
  /** True when applying this would make something public, which needs saying. */
  requiresAcknowledgement: boolean;
  outcomes: SrTypeBulkOutcome[];
  detail: string;
};

/* One query string, built once, skipping anything empty.
 *
 * Written out by hand at well over a hundred call sites in this file as
 * `${a ? `x=${a}&` : ''}${b ? …}`, which is where the stray trailing `&` and the
 * un-encoded value come from. New code uses this; the existing sites are left
 * alone rather than rewritten in a delivery about water billing. */
function query(p: Record<string, string | number | boolean | undefined | null>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== null && v !== '' && v !== false) u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
}

export const api = {
  // ---- Changes for Claude version 5 (build 35) ----
  titleTypesAll: (): Promise<any[]> => req('/api/property-title-types'),
  titleTypeSave: (b: any): Promise<any> => req('/api/property-title-types', { method: 'POST', body: JSON.stringify(b) }),
  /* Build 58 (Changes v18): each structure has its own level names. */
  orgLevels: (structureId?: string): Promise<Array<{ kind: string; level: number; name: string }>> => req(`/api/org/levels${structureId ? `?structureId=${encodeURIComponent(structureId)}` : ''}`),
  orgSaveLevels: (levels: any[], structureId?: string): Promise<any[]> => req('/api/org/levels', { method: 'POST', body: JSON.stringify({ levels, structureId }) }),
  orgNodes: (structureId?: string): Promise<any> => req(`/api/org/nodes${structureId ? `?structureId=${structureId}` : ''}`),
  orgAsAt: (date: string, structureId?: string): Promise<any> => req(`/api/org/as-at?date=${encodeURIComponent(date)}${structureId ? `&structureId=${structureId}` : ''}`),
  orgUnitHistory: (id: string): Promise<any[]> => req(`/api/org/units/${id}/history`),
  orgMoveUnit: (id: string, parentId: string | null): Promise<any> => req(`/api/org/units/${id}/move`, { method: 'POST', body: JSON.stringify({ parentId }) }),
  orgRestructures: (): Promise<any[]> => req('/api/org/restructures'),
  orgSaveRestructure: (b: any): Promise<any> => req('/api/org/restructures', { method: 'POST', body: JSON.stringify(b) }),
  orgRestructure: (id: string): Promise<any> => req(`/api/org/restructures/${id}`),
  orgRestructurePreview: (id: string): Promise<any> => req(`/api/org/restructures/${id}/preview`),
  orgRestructureAddChange: (id: string, b: any): Promise<any> => req(`/api/org/restructures/${id}/changes`, { method: 'POST', body: JSON.stringify(b) }),
  orgRestructureRemoveChange: (id: string, changeId: string): Promise<any> => req(`/api/org/restructures/${id}/changes/${changeId}/remove`, { method: 'POST', body: '{}' }),
  orgRestructureAct: (id: string, act: 'schedule' | 'unschedule' | 'cancel' | 'apply'): Promise<any> => req(`/api/org/restructures/${id}/${act}`, { method: 'POST', body: '{}' }),
  srSyncTeamStructure: (groupId: string): Promise<any> => req(`/api/sr/action-groups/${groupId}/sync-structure`, { method: 'POST', body: '{}' }),
  // ---- CRM compliance pack, parts 6 and 7 (build 34) ----
  secClassification: (): Promise<{ label: string | null; colour: string | null; modules: Record<string, { label: string; colour: string | null }> }> => req('/api/security/classification'),
  secSettings: (): Promise<any> => req('/api/security/settings'),
  secSave: (b: any): Promise<any> => req('/api/security/settings', { method: 'POST', body: JSON.stringify(b) }),
  secScannerTest: (b: any): Promise<{ ok: boolean; message: string }> => req('/api/security/scanner/test', { method: 'POST', body: JSON.stringify(b) }),
  exportRequests: (status?: string): Promise<any> => req(`/api/export/requests${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  exportApprove: (id: string, note?: string): Promise<any> => req(`/api/export/requests/${id}/approve`, { method: 'POST', body: JSON.stringify({ note }) }),
  exportRefuse: (id: string, note: string): Promise<any> => req(`/api/export/requests/${id}/refuse`, { method: 'POST', body: JSON.stringify({ note }) }),
  exportDownload: (id: string): Promise<any> => req(`/api/export/requests/${id}/download`, { method: 'POST', body: '{}' }),
  scheduleApprove: (id: string): Promise<any> => req(`/api/reports/schedules/${id}/approve`, { method: 'POST', body: '{}' }),
  sftpDestinations: (): Promise<any[]> => req('/api/connections/sftp/destinations'),
  sftpSave: (b: any): Promise<any> => req('/api/connections/sftp/destinations', { method: 'POST', body: JSON.stringify(b) }),
  sftpTest: (code: string): Promise<{ ok: boolean; message: string }> => req(`/api/connections/sftp/destinations/${encodeURIComponent(code)}/test`, { method: 'POST', body: '{}' }),
  sftpDeliveries: (q: { destination?: string; status?: string } = {}): Promise<any[]> => req(`/api/connections/sftp/deliveries?${new URLSearchParams(q as any).toString()}`),
  sftpRetry: (id: string): Promise<any> => req(`/api/connections/sftp/deliveries/${id}/retry`, { method: 'POST', body: '{}' }),
  siemDestinations: (): Promise<{ rows: any[]; eventTypes: string[] }> => req('/api/siem/destinations'),
  siemSave: (b: any): Promise<any> => req('/api/siem/destinations', { method: 'POST', body: JSON.stringify(b) }),
  siemTest: (code: string): Promise<{ ok: boolean; message: string }> => req(`/api/siem/destinations/${encodeURIComponent(code)}/test`, { method: 'POST', body: '{}' }),
  fsMapping: (): Promise<any> => req('/api/sr/field-service/mapping'),
  fsSaveMapping: (b: any): Promise<any> => req('/api/sr/field-service/mapping', { method: 'POST', body: JSON.stringify(b) }),
  fsForRequest: (id: string): Promise<any> => req(`/api/sr/field-service/requests/${id}`),
  fsSend: (id: string, again = false): Promise<any> => req(`/api/sr/field-service/requests/${id}/send`, { method: 'POST', body: JSON.stringify({ again }) }),
  // ---- The rest of the council's forms (24) ----
  pirRules: (): Promise<any[]> => req('/api/personal-info/rules'),
  pirSaveRule: (code: string, b: any): Promise<any[]> => req(`/api/personal-info/rules/${code}`, { method: 'PUT', body: JSON.stringify(b) }),
  pirConfirmRule: (code: string): Promise<any[]> => req(`/api/personal-info/rules/${code}/confirm`, { method: 'POST', body: '{}' }),
  pirList: (): Promise<any[]> => req('/api/personal-info'),
  pirInventory: (id: string): Promise<any> => req(`/api/personal-info/${id}/inventory`),
  pirStart: (id: string): Promise<any> => req(`/api/personal-info/${id}/start`, { method: 'POST', body: '{}' }),
  pirComplete: (id: string, b: any): Promise<any> => req(`/api/personal-info/${id}/complete`, { method: 'POST', body: JSON.stringify(b) }),
  pirDecline: (id: string, b: any): Promise<any> => req(`/api/personal-info/${id}/decline`, { method: 'POST', body: JSON.stringify(b) }),
  ftRules: (): Promise<any[]> => req('/api/fire-time/rules'),
  ftSaveRule: (code: string, b: any): Promise<any[]> => req(`/api/fire-time/rules/${code}`, { method: 'PUT', body: JSON.stringify(b) }),
  ftConfirmRule: (code: string): Promise<any[]> => req(`/api/fire-time/rules/${code}/confirm`, { method: 'POST', body: '{}' }),
  ftList: (): Promise<any[]> => req('/api/fire-time'),
  ftGrant: (id: string, b: any): Promise<any> => req(`/api/fire-time/${id}/grant`, { method: 'POST', body: JSON.stringify(b) }),
  ftDecline: (id: string, b: any): Promise<any> => req(`/api/fire-time/${id}/decline`, { method: 'POST', body: JSON.stringify(b) }),
  fiList: (state: string): Promise<any[]> => req(`/api/permit-inspections${state ? `?state=${state}` : ''}`),
  fiBook: (id: string, b: any): Promise<any> => req(`/api/permit-inspections/${id}/book`, { method: 'POST', body: JSON.stringify(b) }),
  fiResult: (id: string, b: any): Promise<any> => req(`/api/permit-inspections/${id}/result`, { method: 'POST', body: JSON.stringify(b) }),
  fiCertificate: (id: string): Promise<any> => req(`/api/permit-inspections/${id}/certificate`),
  rcRules: (): Promise<any[]> => req('/api/rating-category-apps/rules'),
  rcSaveRule: (code: string, b: any): Promise<any[]> => req(`/api/rating-category-apps/rules/${code}`, { method: 'PUT', body: JSON.stringify(b) }),
  rcConfirmRule: (code: string): Promise<any[]> => req(`/api/rating-category-apps/rules/${code}/confirm`, { method: 'POST', body: '{}' }),
  rcList: (): Promise<any[]> => req('/api/rating-category-apps'),
  rcDecide: (id: string, b: any): Promise<any> => req(`/api/rating-category-apps/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  raRebates: (): Promise<any[]> => req('/api/rebate-apps/rebates'),
  raOffer: (id: string, b: any): Promise<any[]> => req(`/api/rebate-apps/rebates/${id}`, { method: 'POST', body: JSON.stringify(b) }),
  raList: (): Promise<any[]> => req('/api/rebate-apps'),
  raDecide: (id: string, b: any): Promise<any> => req(`/api/rebate-apps/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  brRules: (): Promise<any[]> => req('/api/bin-requests/rules'),
  brSaveRule: (code: string, b: any): Promise<any[]> => req(`/api/bin-requests/rules/${code}`, { method: 'PUT', body: JSON.stringify(b) }),
  brConfirmRule: (code: string): Promise<any[]> => req(`/api/bin-requests/rules/${code}/confirm`, { method: 'POST', body: '{}' }),
  brList: (): Promise<any[]> => req('/api/bin-requests'),
  brLevy: (): Promise<any[]> => req('/api/bin-requests/levy-list'),
  brApprove: (id: string, b: any): Promise<any> => req(`/api/bin-requests/${id}/approve`, { method: 'POST', body: JSON.stringify(b) }),
  brDeliver: (id: string, b: any): Promise<any> => req(`/api/bin-requests/${id}/deliver`, { method: 'POST', body: JSON.stringify(b) }),
  brDecline: (id: string, b: any): Promise<any> => req(`/api/bin-requests/${id}/decline`, { method: 'POST', body: JSON.stringify(b) }),
  nsRules: (): Promise<any[]> => req('/api/nature-strip/rules'),
  nsSaveRule: (code: string, b: any): Promise<any[]> => req(`/api/nature-strip/rules/${code}`, { method: 'PUT', body: JSON.stringify(b) }),
  nsConfirmRule: (code: string): Promise<any[]> => req(`/api/nature-strip/rules/${code}/confirm`, { method: 'POST', body: '{}' }),
  nsList: (): Promise<any[]> => req('/api/nature-strip'),
  nsApprove: (id: string, b: any): Promise<any> => req(`/api/nature-strip/${id}/approve`, { method: 'POST', body: JSON.stringify(b) }),
  nsDecline: (id: string, b: any): Promise<any> => req(`/api/nature-strip/${id}/decline`, { method: 'POST', body: JSON.stringify(b) }),
  // ---- works scheduling and My Jobs (Job Costing, build 23) ----
  wsUsers: (): Promise<any[]> => req('/api/jobs/schedule/users'),
  wsCrews: (): Promise<any[]> => req('/api/jobs/schedule/crews'),
  wsSaveCrew: (b: any): Promise<any[]> => req('/api/jobs/schedule/crews', { method: 'POST', body: JSON.stringify(b) }),
  wsBoard: (from: string, to: string): Promise<any> => req(`/api/jobs/schedule/board?from=${from}&to=${to}`),
  wsUnscheduled: (): Promise<any[]> => req('/api/jobs/schedule/unscheduled'),
  wsDayMap: (date: string): Promise<any> => req(`/api/jobs/schedule/day-map?date=${date}`),
  wsMy: (date: string): Promise<any> => req(`/api/jobs/schedule/my?date=${date}`),
  wsSchedule: (b: any): Promise<any> => req('/api/jobs/schedule/visits', { method: 'POST', body: JSON.stringify(b) }),
  wsReschedule: (id: string, b: any): Promise<any> => req(`/api/jobs/schedule/visits/${id}`, { method: 'POST', body: JSON.stringify(b) }),
  wsCancel: (id: string, b: any): Promise<any> => req(`/api/jobs/schedule/visits/${id}/cancel`, { method: 'POST', body: JSON.stringify(b) }),
  wsStatus: (id: string, b: any): Promise<any> => req(`/api/jobs/schedule/visits/${id}/status`, { method: 'POST', body: JSON.stringify(b) }),
  grid: (view: string, filters: Record<string, string>, page: number): Promise<GridResponse> => {
    const p = new URLSearchParams({ view, page: String(page) });
    for (const [k, v] of Object.entries(filters)) if (v) p.set(`f_${k}`, v);
    return req(`/api/properties?${p.toString()}`);
  },
  config: (): Promise<{ council: any; maps: MapConfig; propertyDefaults?: Record<string, string>; currentUser?: string }> => req('/api/config'),
  // ---- System health (Administration → System Health) ----
  // Deliberately untyped beyond `any`: the watchdog decides which checks exist,
  // and a council on a newer build must not have its health screen fall over
  // because the client's interface predates a check that was added.
  opsHealth: (): Promise<any> => req('/api/ops/health'),
  opsRunChecks: (): Promise<any> => req('/api/ops/health/run', { method: 'POST' }),
  /* Restore tests (admin.health, like the rest of System Health) and the exit export (admin.config). */
  restoreTests: (): Promise<any> => req('/api/ops/restore-tests'),
  recordRestoreTest: (b: any): Promise<any> => req('/api/ops/restore-tests', { method: 'POST', body: JSON.stringify(b) }),
  exitExports: (): Promise<any[]> => req('/api/ops/exit-exports'),
  startExitExport: (): Promise<any> => req('/api/ops/exit-exports', { method: 'POST' }),
  /* WF-H1, WF-H2: availability, planned maintenance and incidents (admin.health). */
  availability: (): Promise<any> => req('/api/ops/availability'),
  /* WF-H4, BR-E10: response times by the month (admin.health). */
  responseTimes: (month?: string): Promise<any> => req(`/api/ops/response-times${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  responseTimeMonths: (): Promise<any[]> => req('/api/ops/response-times/months'),
  maintenanceWindows: (): Promise<any[]> => req('/api/ops/maintenance-windows'),
  addMaintenanceWindow: (b: any): Promise<any> => req('/api/ops/maintenance-windows', { method: 'POST', body: JSON.stringify(b) }),
  incidents: (): Promise<any[]> => req('/api/ops/incidents'),
  openIncident: (b: any): Promise<any> => req('/api/ops/incidents', { method: 'POST', body: JSON.stringify(b) }),
  updateIncident: (id: number, b: any): Promise<any> => req(`/api/ops/incidents/${id}`, { method: 'PATCH', body: JSON.stringify(b) }),
  /* The outbound withheld ledger, shown on System Health.
   *
   * `admin.health`, the SAME permission /api/ops/health requires and the same
   * one the System Health menu entry and screen gate on. The endpoint is
   * environment.controller.ts's @RequirePermission('admin.health') route, and
   * this product has repeatedly shipped a control gated on one permission whose
   * endpoint required another, so the three are written down together here:
   * menu (App.tsx) = screen (App.tsx NoAccess) = route.
   *
   * Untyped beyond `any` for the same reason as the two calls above: the shape
   * grows a field whenever a new outbound channel is guarded, and a council on a
   * newer build must not get a broken screen out of it. */
  envWithheld: (): Promise<any> => req('/api/environment/withheld'),
  setPropertyDefaults: (dto: Record<string, string>) => req('/api/config/property-defaults', { method: 'PATCH', body: JSON.stringify(dto) }),
  // ---- Administration → Council Identity ----
  // The council's own name and the contact block its rate notices, certificates
  // and receipts print. `councilCode` is separate because the code is the tenant
  // key rather than a label — see config/council-identity.service.ts.
  councilIdentity: (): Promise<{ code: string; identity: CouncilIdentity }> => req('/api/config/council-identity'),
  setCouncilIdentity: (dto: Partial<CouncilIdentity>): Promise<{ code: string; identity: CouncilIdentity; changed: string[] }> =>
    req('/api/config/council-identity', { method: 'PATCH', body: JSON.stringify(dto) }),
  councilCode: (): Promise<CouncilCodeStatus> => req('/api/config/council-code'),
  setCouncilCode: (code: string, confirm: string): Promise<{ code: string; changed: boolean; previous?: string; message: string; nextSteps?: string[] }> =>
    req('/api/config/council-code', { method: 'PATCH', body: JSON.stringify({ code, confirm }) }),
  // ---- Administration → Council Identity → Brand ----
  // The READ is the public /api/brand, not a staff-only mirror of it, so what
  // this screen shows is by construction what every app and every printed notice
  // will get. The WRITES sit beside the identity routes, on `admin.config`, and
  // are audited the same way.
  councilBrand: (): Promise<CouncilBrand> => req('/api/brand'),
  setCouncilBrand: (dto: { colour: string; shortName: string; copyright?: string; poweredBy?: boolean }): Promise<CouncilBrand> =>
    req('/api/config/council-brand', { method: 'PATCH', body: JSON.stringify(dto) }),
  uploadCouncilLogo: (dto: { fileName: string; dataBase64: string }): Promise<CouncilLogoFile> =>
    req('/api/config/council-brand/logo', { method: 'POST', body: JSON.stringify(dto) }),
  removeCouncilLogo: (): Promise<{ removed: boolean }> =>
    req('/api/config/council-brand/logo', { method: 'DELETE' }),
  /** The absolute URL of a logo the API serves. An <img> needs the whole thing,
   *  because in the shipped shape the app and the API are different origins. */
  apiUrl: (path: string): string => API_BASE + path,
  /* ---- THE MODULE SWITCHES -------------------------------------------------
     The catalogue is SERVED, not duplicated here: the labels, the blurbs, what
     each switch covers, what it needs and what switching it off would take with
     it all come from the API. A second copy of that list in the web app is a
     second thing to keep in step, and a warning computed separately from the
     rule it warns about is a warning that will one day be wrong. */
  moduleSwitches: (): Promise<ModuleSwitchOverview> => req('/api/config/modules'),
  updateModuleSwitches: (staff: Record<string, boolean>, resident: Record<string, boolean>, placement: ModulePlacementMap): Promise<ModuleSwitchOverview> =>
    req('/api/config/modules', { method: 'PATCH', body: JSON.stringify({ staff, resident, placement }) }),
  /** What the switches WOULD look like. Writes nothing: it is how the screen can
   *  say what a switch costs before anybody commits to it, using the same
   *  calculation the server will act on. */
  previewModuleSwitches: (staff: Record<string, boolean>, resident: Record<string, boolean>, placement: ModulePlacementMap): Promise<ModuleSwitchOverview> =>
    req('/api/config/modules/preview', { method: 'POST', body: JSON.stringify({ staff, resident, placement }) }),
  /** Which staff modules this council has on. Readable by every officer, because
   *  it is what their own menu is built from. */
  enabledModules: (): Promise<{ staff: Record<string, boolean> }> => req('/api/config/modules/enabled'),
  residentAppConfig: (): Promise<{ modules: Record<string, boolean> }> => req('/api/config/resident-app'),
  updateResidentAppConfig: (modules: Record<string, boolean>): Promise<{ modules: Record<string, boolean> }> => req('/api/config/resident-app', { method: 'PATCH', body: JSON.stringify({ modules }) }),
  /* Installed versus opened in a browser, by platform, over 90 days. A count and
   * nothing else: the table behind it holds no identifier of any kind (migration
   * 0210). It is the only evidence in the "does this council need an app in the
   * App Store?" argument, because on iOS push works ONLY from an installed app. */
  residentAppReach: (): Promise<ResidentAppReach> => req('/api/config/resident-app/reach'),
  property: (id: string) => req(`/api/properties/${id}`),
  retireProperty: (id: string) => req(`/api/properties/${id}/retire`, { method: 'PATCH' }),
  cancelProperty: (id: string) => req(`/api/properties/${id}/cancel`, { method: 'PATCH' }),
  restoreProperty: (id: string) => req(`/api/properties/${id}/restore`, { method: 'PATCH' }),
  deleteProperty: (id: string, force = false) => req(`/api/properties/${id}${force ? '?force=1' : ''}`, { method: 'DELETE' }),
  fields: (entity: string, all?: boolean): Promise<{ entity: string; fields: FieldDef[] }> => req(`/api/metadata/entities/${entity}/fields${all ? '?all=1' : ''}`),
  lookup: (setCode: string): Promise<Array<{ code: string; label: string; parentCode?: string | null }>> => req(`/api/metadata/lookups/${setCode}`),
  createProperty: (body: any) => req('/api/properties', { method: 'POST', body: JSON.stringify(body) }),
  updateProperty: (id: string, body: any) => req(`/api/properties/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  setLocation: (id: string, lat: number, lng: number) => req(`/api/properties/${id}/location`, { method: 'PATCH', body: JSON.stringify({ lat, lng }) }),
  suggestAddress: (q: string): Promise<Array<{ label: string; streetId: string; suburb?: string; postcode?: string }>> =>
    req(`/api/properties/search/address?q=${encodeURIComponent(q)}`),
  quickFindAddress: (q: string): Promise<Array<{ label: string; streetId: string; streetLabel: string; numberPart: string }>> =>
    req(`/api/properties/search/address-full?q=${encodeURIComponent(q)}`),
  titleTypes: (): Promise<Array<{ code: string; name: string; label: string; kind: string; isStrata: boolean; template?: string; example?: string | null; fields: Array<{ code: string; label: string; required: boolean }> }>> => req('/api/metadata/title-types'),
  // generic grid (any register/module)
  //
  // `sort` is a field code plus a direction. The grid endpoint has always
  // accepted `sort` / `sortDir` (GridController.toReq) and validates the field
  // against the view's sortable columns — the staff app simply never sent them,
  // which is why the two biggest registers (Properties, Customers) could not be
  // sorted by any column while every in-memory DataGrid screen could. Sorting
  // has to happen server-side here: these grids are PAGED on the server, so
  // re-ordering only the 25 rows on screen would be a lie.
  gridView: (viewCode: string, filters: Record<string, string>, page: number, sort?: { key: string; dir: 'asc' | 'desc' } | null): Promise<GridResponse> => {
    const p = new URLSearchParams({ page: String(page) });
    for (const [k, v] of Object.entries(filters)) if (v) p.set(`f_${k}`, v);
    if (sort?.key) { p.set('sort', sort.key); p.set('sortDir', sort.dir); }
    return req(`/api/grid/${viewCode}?${p.toString()}`);
  },
  gridColumns: (viewCode: string): Promise<{ view: string; entity: string; fields: Array<{ code: string; formLabel: string; queryLabel: string; dataType: string; inGrid: boolean }> }> => req(`/api/metadata/grid-views/${viewCode}/columns`),
  addGridColumn: (viewCode: string, fieldCode: string) => req(`/api/metadata/grid-views/${viewCode}/columns`, { method: 'POST', body: JSON.stringify({ fieldCode }) }),
  removeGridColumn: (viewCode: string, fieldCode: string) => req(`/api/metadata/grid-views/${viewCode}/columns/${fieldCode}`, { method: 'DELETE' }),
  // registers
  streetTypes: (): Promise<Array<{ id: string; name: string; abbreviation: string }>> => req('/api/registers/street-types'),
  levelTypes: (): Promise<Array<{ id: string; code: string; name: string; abbreviation: string }>> => req('/api/registers/level-types'),
  unitTypes: (): Promise<Array<{ id: string; code: string; name: string; abbreviation: string }>> => req('/api/registers/unit-types'),
  suburbsList: (): Promise<Array<{ id: string; name: string; postcode: string; state: string }>> => req('/api/registers/suburbs'),
  // Address types the council defines (build 31): street, level and unit types.
  addressTypes: (list: 'street' | 'level' | 'unit'): Promise<any[]> => req(`/api/address-types/${list}`),
  createAddressType: (list: string, dto: any) => req(`/api/address-types/${list}`, { method: 'POST', body: JSON.stringify(dto) }),
  updateAddressType: (list: string, id: string, dto: any) => req(`/api/address-types/${list}/${id}`, { method: 'PUT', body: JSON.stringify(dto) }),
  deactivateAddressType: (list: string, id: string) => req(`/api/address-types/${list}/${id}/deactivate`, { method: 'POST', body: '{}' }),
  activateAddressType: (list: string, id: string) => req(`/api/address-types/${list}/${id}/activate`, { method: 'POST', body: '{}' }),
  getStreet: (id: string) => req(`/api/registers/streets/${id}`),
  createStreet: (dto: any) => req('/api/registers/streets', { method: 'POST', body: JSON.stringify(dto) }),
  updateStreet: (id: string, dto: any) => req(`/api/registers/streets/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  deleteStreet: (id: string) => req(`/api/registers/streets/${id}`, { method: 'DELETE' }),
  getSuburb: (id: string) => req(`/api/registers/suburbs/${id}`),
  createSuburb: (dto: any) => req('/api/registers/suburbs', { method: 'POST', body: JSON.stringify(dto) }),
  updateSuburb: (id: string, dto: any) => req(`/api/registers/suburbs/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  importFormats: (): Promise<Array<{ code: string; name: string; jurisdiction: string; kind: string; matchKeyField: string }>> => req('/api/imports/formats'),
  runTitleImport: (dto: { sourceFormatCode: string; content: string; fileName?: string; createUnmatched?: boolean }) => req('/api/imports/title-particulars', { method: 'POST', body: JSON.stringify(dto) }),
  importRecords: (dto: { entity: string; rows: Array<Record<string, any>> }): Promise<ImportResult> => req('/api/imports/records', { method: 'POST', body: JSON.stringify(dto) }),
  importTemplateUrl: (entity: string): string => withToken(`${API_BASE}/api/imports/template/${entity}`),
  importExportUrl: (entity: string): string => withToken(`${API_BASE}/api/imports/export/${entity}`),
  importSchema: (entity: string): Promise<{ entity: string; label: string; fields: Array<{ code: string; label: string; required: boolean; hint?: string | null }> }> => req(`/api/imports/schema/${entity}`),
  addLookup: (setCode: string, label: string): Promise<{ code: string; label: string }> => req(`/api/metadata/lookups/${setCode}`, { method: 'POST', body: JSON.stringify({ label }) }),
  createField: (entity: string, dto: any) => req(`/api/metadata/entities/${entity}/fields`, { method: 'POST', body: JSON.stringify(dto) }),
  updateField: (entity: string, code: string, dto: any) => req(`/api/metadata/entities/${entity}/fields/${code}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  deleteField: (entity: string, code: string): Promise<{ deleted: string }> => req(`/api/metadata/entities/${entity}/fields/${code}`, { method: 'DELETE' }),
  lookupAll: (setCode: string): Promise<Array<{ code: string; label: string; sortOrder: number; isActive: boolean }>> => req(`/api/metadata/lookups/${setCode}?all=1`),
  updateLookup: (setCode: string, code: string, dto: { label?: string; isActive?: boolean }) => req(`/api/metadata/lookups/${setCode}/${code}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  /* Build 36: bulk update of property data, and the kerbside panel on the property form. */
  propertyBulkMatch: (selection: any): Promise<{ matched: number; sample: any[]; note: string | null; describe: string }> => req('/api/property-bulk/count', { method: 'POST', body: JSON.stringify({ selection }) }),
  propertyBulkApply: (dto: { selection: any; changes: any; confirmCount?: number }): Promise<{ matched: number; describe: string; done: string[] }> => req('/api/property-bulk/apply', { method: 'POST', body: JSON.stringify(dto) }),
  propertyBulkPlaces: (kind: 'street' | 'suburb' | 'property', q: string): Promise<any[]> => req(`/api/property-bulk/places?kind=${kind}&q=${encodeURIComponent(q)}`),
  propertyCollectionOptions: (): Promise<{ zones: any[]; services: any[]; cleanupsPerYear: Record<string, number> }> => req('/api/property-collection-options'),
  propertyCollection: (id: string): Promise<any> => req(`/api/properties/${id}/collection`),
  savePropertyCollection: (id: string, dto: { zoneId?: string | null; serviceTypeId?: string | null; cleanupDates?: string[]; years?: number[] }): Promise<any> => req(`/api/properties/${id}/collection`, { method: 'POST', body: JSON.stringify(dto) }),
  sequences: (): Promise<Sequence[]> => req('/api/metadata/sequences'),
  updateSequence: (code: string, dto: Partial<Sequence>) => req(`/api/metadata/sequences/${code}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  gisSettings: (): Promise<{ enabled: boolean; provider: string; url: string; notes?: string }> => req('/api/gis/settings'),
  updateGisSettings: (dto: { enabled?: boolean; provider?: string; url?: string }) => req('/api/gis/settings', { method: 'PATCH', body: JSON.stringify(dto) }),
  gisSearch: (q: string): Promise<{ provider: string; error?: string; candidates: Array<{ label: string; lat?: number; lng?: number; streetId?: string }> }> => req(`/api/gis/address-search?q=${encodeURIComponent(q)}`),
  /** Build 53: the tiles every map draws: Google (through the council's server) or OpenStreetMap. */
  mapTilesInfo: (): Promise<{ provider: string; tileUrl?: string; attribution?: string; reason?: string | null }> => req('/api/maps/tiles/info'),
  mapTilesTest: (): Promise<{ ok: boolean; message: string }> => req('/api/maps/tiles/test'),
  apiBase: (): string => API_BASE,
  staffMobileMe: (): Promise<{ features: any[]; arranged?: boolean }> => req('/api/staff-mobile/me'),
  staffMobileModules: (): Promise<any[]> => req('/api/staff-mobile/modules'),
  staffMobileSaveCouncil: (b: { order?: string[]; enabled?: Record<string, boolean> }): Promise<any[]> => req('/api/staff-mobile/modules', { method: 'PUT', body: JSON.stringify(b) }),
  staffMobileSaveOrder: (keys: string[]): Promise<any> => req('/api/staff-mobile/my-order', { method: 'PUT', body: JSON.stringify({ keys }) }),
  staffMobileResetOrder: (): Promise<any> => req('/api/staff-mobile/my-order', { method: 'DELETE' }),
  staffMobileSave: (enabled: Record<string, boolean>): Promise<any[]> => req('/api/staff-mobile/modules', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  gridRecordActions: (): Promise<Array<{ grid: string; edit: boolean; delete: boolean }>> => req('/api/grid-records/actions'),
  gridRecordDelete: (grid: string, id: string): Promise<{ deleted: boolean; switchedOff?: boolean; message: string }> => req(`/api/grid-records/${encodeURIComponent(grid)}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  mapsSettings: (): Promise<{ provider: string; googleApiKey: string; tileUrl?: string; tileAttribution?: string }> => req('/api/gis/maps'),
  updateMapsSettings: (dto: { googleApiKey?: string; provider?: string; tileUrl?: string; tileAttribution?: string }) => req('/api/gis/maps', { method: 'PATCH', body: JSON.stringify(dto) }),
  auspostSettings: (): Promise<{ enabled: boolean; provider: string; apiUrl: string; apiKey: string }> => req('/api/auspost/settings'),
  updateAuspostSettings: (dto: { enabled?: boolean; provider?: string; apiUrl?: string; apiKey?: string }) => req('/api/auspost/settings', { method: 'PATCH', body: JSON.stringify(dto) }),
  auspostValidate: (address: string): Promise<AuspostValidation> => req('/api/auspost/validate', { method: 'POST', body: JSON.stringify({ address }) }),
  validateCustomerPostal: (id: string): Promise<AuspostValidation> => req(`/api/auspost/customers/${id}/validate-postal`, { method: 'POST' }),
  communications: (entity: string, id: string): Promise<CommunicationRow[]> =>
    req(`/api/communications?entity=${entity}&id=${id}`),
  addCommunication: (dto: { entityCode: string; recordId: string; kind: string; direction: string; subject?: string; body?: string; occurredAt?: string }) =>
    req('/api/communications', { method: 'POST', body: JSON.stringify(dto) }),
  deleteCommunication: (id: string) => req(`/api/communications/${id}`, { method: 'DELETE' }),
  /** The message as the resident received it. See SentMessage below. */
  sentMessage: (communicationId: string): Promise<SentMessage> =>
    req(`/api/communications/${communicationId}/message`),
  /* The staff menu (11 November): the officer's favourites, and the council's layout. */
  myMenu: (): Promise<{ favourites: Array<{ key: string; label: string }>; layout: MenuLayout }> => req('/api/me/menu'),
  saveMenuFavourites: (items: Array<{ key: string; label: string }>): Promise<{ favourites: Array<{ key: string; label: string }>; layout: MenuLayout }> =>
    req('/api/me/menu/favourites', { method: 'PUT', body: JSON.stringify({ items }) }),
  menuLayout: (): Promise<MenuLayout> => req('/api/menu-layout'),
  saveMenuLayout: (layout: MenuLayout): Promise<MenuLayout> => req('/api/menu-layout', { method: 'PUT', body: JSON.stringify(layout) }),
  /* Ask iConcierge (12 November): a plan for a request, and values for the open form. */
  staffAssistPlan: (b: { message: string; screens: Array<{ key: string; label: string; section: string }> }): Promise<{ reply: string; screenKey: string | null; screenLabel: string | null; steps: string[]; intent: string; caution: string | null; alternatives: Array<{ key: string; label: string; section: string }>; ai: boolean }> =>
    req('/api/assistant/staff/plan', { method: 'POST', body: JSON.stringify(b) }),
  staffAssistFill: (b: { message: string; fields: Array<{ id: string; label: string; type: string; options?: string[] }> }): Promise<{ values: Record<string, string>; ai: boolean }> =>
    req('/api/assistant/staff/fill', { method: 'POST', body: JSON.stringify(b) }),
  rateNoticeTemplate: (): Promise<{ template: any; defaults: any; mergeFields: Array<{ key: string; label: string }> }> => req('/api/rates/notice-template'),
  saveRateNoticeTemplate: (t: any): Promise<any> => req('/api/rates/notice-template', { method: 'PUT', body: JSON.stringify(t) }),
  // The Lockhart demonstration (12 November): interest holds, part exempt land, linked assessments, splitting.
  interestHolds: (assessmentId?: string): Promise<any[]> => req(`/api/rates/interest-holds${assessmentId ? `?assessmentId=${encodeURIComponent(assessmentId)}` : ''}`),
  addInterestHold: (b: { assessmentId?: string; allAssessments?: boolean; fromDate?: string; toDate?: string; days?: number; reason: string }): Promise<any> => req('/api/rates/interest-holds', { method: 'POST', body: JSON.stringify(b) }),
  cancelInterestHold: (id: string): Promise<any> => req(`/api/rates/interest-holds/${id}/cancel`, { method: 'POST', body: '{}' }),
  partExempt: (id: string): Promise<any> => req(`/api/rates/assessments/${id}/part-exempt`),
  savePartExempt: (id: string, b: any): Promise<any> => req(`/api/rates/assessments/${id}/part-exempt`, { method: 'PUT', body: JSON.stringify(b) }),
  splitPreview: (id: string): Promise<{ assessment: any; parcels: Array<{ id: string; parcelNumber: string; lot: string | null; plan: string | null; landArea: number | null }> }> => req(`/api/rates/assessments/${id}/split`),
  splitAssessment: (id: string, b: any): Promise<any> => req(`/api/rates/assessments/${id}/split`, { method: 'POST', body: JSON.stringify(b) }),
  assessmentGroups: (): Promise<any[]> => req('/api/rates/assessment-groups'),
  assessmentGroupFor: (assessmentId: string): Promise<any> => req(`/api/rates/assessment-groups/for/${assessmentId}`),
  saveAssessmentGroup: (b: any): Promise<any> => req('/api/rates/assessment-groups', { method: 'POST', body: JSON.stringify(b) }),
  deleteAssessmentGroup: (id: string): Promise<any> => req(`/api/rates/assessment-groups/${id}`, { method: 'DELETE' }),
  planGroupPayment: (id: string, amount: number): Promise<any> => req(`/api/rates/assessment-groups/${id}/plan`, { method: 'POST', body: JSON.stringify({ amount }) }),
  payGroup: (id: string, b: any): Promise<any> => req(`/api/rates/assessment-groups/${id}/pay`, { method: 'POST', body: JSON.stringify(b) }),
  exportTable: (b: { title: string; columns: string[]; rows: Array<Array<string | number | null>>; format: 'xlsx' | 'docx' | 'pdf' | 'csv'; filters?: string[]; fullRegister?: boolean }): Promise<{ filename: string; contentType: string; contentBase64: string; pendingApproval?: boolean; message?: string }> =>
    req('/api/export/table', { method: 'POST', body: JSON.stringify(b) }),
  certificateRegister: (f: { type?: string; q?: string; status?: string } = {}): Promise<any[]> =>
    req(`/api/certificates/register?${new URLSearchParams(Object.entries(f).filter(([, v]) => v) as any).toString()}`),
  certificateTypes: (): Promise<Array<{ code: string; label: string; fee?: number | null; feeId?: string | null; glAccount?: string | null }>> => req('/api/certificates/types'),
  propertyCertificates: (pid: string): Promise<Array<{ id: string; certificateNumber: string; typeCode: string; typeLabel: string; applicantName: string; fee: number; status: string; issuedAt: string }>> =>
    req(`/api/certificates/property/${pid}`),
  issueCertificate: (dto: { propertyId: string; typeCode: string; applicantName?: string; applicantReference?: string; waiveFee?: boolean; extraNotations?: any[]; additionalText?: string; notes?: string }): Promise<{ id: string; certificateNumber: string; fee?: number; feeWaived?: boolean }> =>
    req('/api/certificates', { method: 'POST', body: JSON.stringify(dto) }),
  cancelCertificate: (id: string) => req(`/api/certificates/${id}/cancel`, { method: 'PATCH' }),
  certificate: (id: string): Promise<any> => req(`/api/certificates/${id}`),
  updateCertificateContent: (id: string, dto: { additionalText?: string; notations?: Array<{ attribute: string; message?: string }> }) =>
    req(`/api/certificates/${id}/content`, { method: 'PATCH', body: JSON.stringify(dto) }),
  certificatePrintUrl: (id: string) => withToken(`${API_BASE}/api/certificates/${id}/print`),
  // Document templates + property documents
  documentTemplates: (all = false): Promise<Array<{ id: string; name: string; category: string; body: string; isActive: boolean }>> =>
    req(`/api/document-templates${all ? '?all=1' : ''}`),
  createDocumentTemplate: (dto: { name: string; category?: string; body?: string }) => req('/api/document-templates', { method: 'POST', body: JSON.stringify(dto) }),
  updateDocumentTemplate: (id: string, dto: any) => req(`/api/document-templates/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  deleteDocumentTemplate: (id: string) => req(`/api/document-templates/${id}`, { method: 'DELETE' }),
  propertyDocuments: (pid: string): Promise<Array<{ id: string; title: string; category: string; status: string; templateName: string; updatedAt: string }>> =>
    req(`/api/documents/property/${pid}`),
  createDocument: (dto: { propertyId: string; templateId?: string; title?: string; body?: string }): Promise<{ id: string }> =>
    req('/api/documents', { method: 'POST', body: JSON.stringify(dto) }),
  document: (id: string): Promise<{ id: string; title: string; category: string; body: string; status: string }> => req(`/api/documents/${id}`),
  updateDocument: (id: string, dto: { title?: string; body?: string; status?: string }) => req(`/api/documents/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  deleteDocument: (id: string) => req(`/api/documents/${id}`, { method: 'DELETE' }),
  documentPrintUrl: (id: string) => withToken(`${API_BASE}/api/documents/${id}/print`),
  extractTemplate: (fileBase64: string, fileName: string): Promise<{ body: string }> =>
    req('/api/document-templates/extract', { method: 'POST', body: JSON.stringify({ fileBase64, fileName }) }),
  emailDocument: (id: string, dto: { to: string; subject?: string; message?: string }): Promise<{ sent: boolean; reason?: string }> =>
    req(`/api/documents/${id}/email`, { method: 'POST', body: JSON.stringify(dto) }),
  emailCertificate: (id: string, dto: { to: string; subject?: string; message?: string }): Promise<{ sent: boolean; reason?: string }> =>
    req(`/api/certificates/${id}/email`, { method: 'POST', body: JSON.stringify(dto) }),
  // `pass` and `clientSecret` are deliberately absent from the response type: the
  // API no longer returns them, only whether one is stored. They remain valid on
  // the way IN — blank means "keep the stored value".
  emailSettings: (): Promise<EmailSettings> => req('/api/email/settings'),
  updateEmailSettings: (dto: any): Promise<EmailSettings> => req('/api/email/settings', { method: 'PATCH', body: JSON.stringify(dto) }),
  clearEmailSecret: (dto: { clearPassword?: boolean; clearClientSecret?: boolean }): Promise<EmailSettings> =>
    req('/api/email/settings/clear-secret', { method: 'POST', body: JSON.stringify(dto) }),
  testEmail: (to: string): Promise<{ sent: boolean; reason?: string }> => req('/api/email/test', { method: 'POST', body: JSON.stringify({ to }) }),
  /* ABN Lookup (the Australian Business Register, 9 November). */
  abrLookup: (abn: string): Promise<any> => req(`/api/abr/abn/${encodeURIComponent(abn.replace(/\D/g, ''))}`),
  abrSearch: (name: string): Promise<{ configured: boolean; results: any[] }> => req(`/api/abr/search?name=${encodeURIComponent(name)}`),
  abrSettings: (): Promise<any> => req('/api/abr/settings'),
  saveAbrSettings: (b: any): Promise<any> => req('/api/abr/settings', { method: 'PATCH', body: JSON.stringify(b) }),
  // Build 39: Bing Mail, EftSure and Credit Sense.
  vendorSettings: (code: string): Promise<any> => req(`/api/integrations/vendor/${code}`),
  vendorSave: (code: string, b: any): Promise<any> => req(`/api/integrations/vendor/${code}`, { method: 'PATCH', body: JSON.stringify(b) }),
  vendorTest: (code: string): Promise<any> => req(`/api/integrations/vendor/${code}/test`, { method: 'POST' }),
  bingAddressCheck: (address: string[]): Promise<any> => req('/api/integrations/bing/address-check', { method: 'POST', body: JSON.stringify({ address }) }),
  bingLetterStatus: (refs: string[]): Promise<any[]> => req('/api/integrations/bing/letter-status', { method: 'POST', body: JSON.stringify({ refs }) }),
  bingUploads: (): Promise<any[]> => req('/api/integrations/bing/uploads'),
  bingFetch: (kind: 'returned' | 'failover'): Promise<any> => req(`/api/integrations/bing/fetch/${kind}`, { method: 'POST' }),
  bingEvents: (kind?: string): Promise<any[]> => req(`/api/integrations/bing/events${kind ? `?kind=${kind}` : ''}`),
  bingUpload: (b: any): Promise<any> => req('/api/integrations/bing/upload', { method: 'POST', body: JSON.stringify(b) }),
  bankChecks: (kind: string, id: string): Promise<any> => req(`/api/integrations/bank/${kind}/${id}`),
  bankVerify: (kind: string, id: string, provider: string): Promise<any> => req(`/api/integrations/bank/${kind}/${id}/verify`, { method: 'POST', body: JSON.stringify({ provider }) }),
  bankVerifyManual: (kind: string, id: string, note: string): Promise<any> => req(`/api/integrations/bank/${kind}/${id}/manual`, { method: 'POST', body: JSON.stringify({ note }) }),
  bankCheckRefresh: (id: string): Promise<any> => req(`/api/integrations/bank/checks/${id}/refresh`, { method: 'POST' }),
  /* The council theme editor (Administration, Council Identity, Appearance). */
  themeSchema: (): Promise<any> => req('/api/theme/admin/schema'),
  themeVersions: (): Promise<any> => req('/api/theme/admin/versions'),
  themeCreate: (b: any): Promise<any> => req('/api/theme/admin/versions', { method: 'POST', body: JSON.stringify(b) }),
  themeUpdate: (id: string, b: any): Promise<any> => req(`/api/theme/admin/versions/${id}`, { method: 'PATCH', body: JSON.stringify(b) }),
  themeValidate: (tokens: any): Promise<any> => req('/api/theme/admin/validate', { method: 'POST', body: JSON.stringify({ tokens }) }),
  themeAct: (id: string, action: string, b: any = {}): Promise<any> => req(`/api/theme/admin/versions/${id}/${action}`, { method: 'POST', body: JSON.stringify(b) }),
  emailActivity: (): Promise<{ checks: Array<{ ok: boolean; text: string }>; events: any[]; retryable?: number }> => req('/api/email/activity'),
  retryFailedEmails: (): Promise<{ requeued: number }> => req('/api/email/retry-failed', { method: 'POST', body: '{}' }),
  updateParcel: (parcelId: string, dto: any) => req(`/api/properties/parcels/${parcelId}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  addParcel: (propertyId: string, dto: { titleTypeCode?: string; lot?: string; plan?: string; section?: string; lpiLotId?: string; landArea?: string; titleFields?: Record<string, any> }): Promise<{ id: string; parcelNumber: string; title: string }> =>
    req(`/api/properties/${propertyId}/parcels`, { method: 'POST', body: JSON.stringify(dto) }),
  subdivideTorrens: (dto: any) => req('/api/property-ops/subdivide/torrens', { method: 'POST', body: JSON.stringify(dto) }),
  subdivideStrata: (dto: any) => req('/api/property-ops/subdivide/strata', { method: 'POST', body: JSON.stringify(dto) }),
  subdivideCompany: (dto: any) => req('/api/property-ops/subdivide/company', { method: 'POST', body: JSON.stringify(dto) }),
  subdividePartStrata: (dto: any) => req('/api/property-ops/subdivide/part-strata', { method: 'POST', body: JSON.stringify(dto) }),
  consolidate: (dto: any) => req('/api/property-ops/consolidate', { method: 'POST', body: JSON.stringify(dto) }),
  // rates assessments for subdivided parcels
  createParcelAssessments: (items: Array<{ propertyId: string; ratingCategoryCode?: string; rateableValue?: number }>) =>
    req('/api/property-ops/create-assessments', { method: 'POST', body: JSON.stringify({ items }) }),
  // parcel maintenance
  searchParcels: (q: string): Promise<any[]> => req(`/api/property-ops/parcels/search?q=${encodeURIComponent(q)}`),
  deleteParcelOp: (id: string) => req(`/api/property-ops/parcels/${id}`, { method: 'DELETE' }),
  // subdivision / consolidation proposals
  proposals: (q?: string): Promise<any[]> => req(`/api/property-ops/proposals${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  /** How many proposals the same search really matches, against the newest 500 the
   *  register shows. This register is permanent and consulted years later — a
   *  proposal is the paper trail for how one parcel became several. */
  proposalsCount: (q?: string): Promise<RegisterCount> => req(`/api/property-ops/proposals/count${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  proposal: (id: string): Promise<any> => req(`/api/property-ops/proposals/${id}`),
  saveProposal: (dto: any) => req('/api/property-ops/proposals', { method: 'POST', body: JSON.stringify(dto) }),
  deleteProposal: (id: string) => req(`/api/property-ops/proposals/${id}`, { method: 'DELETE' }),
  executeProposal: (id: string, dto: any) => req(`/api/property-ops/proposals/${id}/execute`, { method: 'POST', body: JSON.stringify(dto) }),
  // sub-resources
  parcels: (id: string) => req(`/api/properties/${id}/parcels`),
  audit: (id: string) => req(`/api/properties/${id}/audit`),
  attributes: (id: string) => req(`/api/properties/${id}/attributes`),
  addAttribute: (id: string, dto: any) => req(`/api/properties/${id}/attributes`, { method: 'POST', body: JSON.stringify(dto) }),
  delAttribute: (aid: string) => req(`/api/properties/attributes/${aid}`, { method: 'DELETE' }),
  attributeTypes: (): Promise<Array<{ code: string; label: string; hasAmount: boolean; amountLabel: string | null; fields: Array<{ code: string; label: string; kind: string; lookupSetCode?: string }> }>> => req('/api/properties/attribute-types'),
  attributeConfig: (code: string): Promise<{ hasAmount: boolean; amountLabel: string | null; fields: Array<{ code: string; label: string; kind: string; lookupSetCode?: string }> }> => req(`/api/properties/attribute-config/${encodeURIComponent(code)}`),
  saveAttributeConfig: (code: string, dto: any) => req(`/api/properties/attribute-config/${encodeURIComponent(code)}`, { method: 'POST', body: JSON.stringify(dto) }),
  improvements: (id: string) => req(`/api/properties/${id}/improvements`),
  addImprovement: (id: string, dto: any) => req(`/api/properties/${id}/improvements`, { method: 'POST', body: JSON.stringify(dto) }),
  delImprovement: (iid: string) => req(`/api/properties/improvements/${iid}`, { method: 'DELETE' }),
  roles: (id: string) => req(`/api/properties/${id}/roles`),
  addRole: (id: string, dto: any) => req(`/api/properties/${id}/roles`, { method: 'POST', body: JSON.stringify(dto) }),
  endRole: (rid: string) => req(`/api/properties/roles/${rid}/end`, { method: 'PATCH' }),
  /* Build 38: the Land Parcels register. Ownership belongs to land parcels; a property is made from one or several. */
  landParcels: (q: { search?: string } = {}): Promise<any[]> => req(`/api/land-parcels${q.search ? `?search=${encodeURIComponent(q.search)}` : ''}`),
  landParcel: (id: string): Promise<any> => req(`/api/land-parcels/${id}`),
  createLandParcel: (body: any): Promise<{ id: string; parcelNumber: string; title: string }> => req('/api/land-parcels', { method: 'POST', body: JSON.stringify(body) }),
  updateLandParcel: (id: string, body: any) => req(`/api/land-parcels/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  addLandParcelOwner: (id: string, body: any) => req(`/api/land-parcels/${id}/owners`, { method: 'POST', body: JSON.stringify(body) }),
  linkParcelsToProperty: (propertyId: string, parcelIds: string[]): Promise<{ linked: number }> => req(`/api/land-parcels/link/${propertyId}`, { method: 'POST', body: JSON.stringify({ parcelIds }) }),
  setPrimaryRole: (rid: string) => req(`/api/properties/roles/${rid}/primary`, { method: 'PATCH' }),
  transferOwnership: (id: string, dto: any) => req(`/api/properties/${id}/ownership/transfer`, { method: 'POST', body: JSON.stringify(dto) }),
  valuations: (id: string) => req(`/api/properties/${id}/valuations`),
  addValuation: (id: string, dto: any) => req(`/api/properties/${id}/valuations`, { method: 'POST', body: JSON.stringify(dto) }),
  delValuation: (vid: string) => req(`/api/properties/valuations/${vid}`, { method: 'DELETE' }),
  attachments: (id: string) => req(`/api/properties/${id}/attachments`),
  addAttachment: (id: string, dto: any) => req(`/api/properties/${id}/attachments`, { method: 'POST', body: JSON.stringify(dto) }),
  delAttachment: (aid: string) => req(`/api/properties/attachments/${aid}`, { method: 'DELETE' }),

  // ---- Property tools: adjoining-owner notifications + flat-file extracts ----
  searchPropertiesTool: (q: string): Promise<Array<{ id: string; propertyNumber: string; address: string }>> =>
    req(`/api/property-tools/search?q=${encodeURIComponent(q)}`),
  notifyRecipients: (ids: string[]): Promise<Array<{ propertyId: string; propertyNumber: string; address: string; owner: string | null }>> =>
    req(`/api/property-tools/notify/recipients?ids=${encodeURIComponent(ids.join(','))}`),
  notifyAdjoining: (dto: { subjectPropertyId?: string; affectedPropertyIds: string[]; subject: string; body: string; includeOccupier?: boolean; reference?: string }): Promise<{ letters: number; properties: number; generated: any[] }> =>
    req('/api/property-tools/notify', { method: 'POST', body: JSON.stringify(dto) }),
  extractUrl: (kind: string): string => withToken(`${API_BASE}/api/property-tools/extract/${kind}`),

  // ---- Customer module ----
  customer: (id: string) => req(`/api/customers/${id}`),
  custDashboard: (q: { from?: string; to?: string } = {}): Promise<any> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    return req(`/api/customers/dashboard${p.toString() ? '?' + p.toString() : ''}`);
  },
  createCustomer: (dto: any) => req('/api/customers', { method: 'POST', body: JSON.stringify(dto) }),
  updateCustomer: (id: string, dto: any) => req(`/api/customers/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  deleteCustomer: (id: string) => req(`/api/customers/${id}`, { method: 'DELETE' }),
  checkCustomerDuplicate: (q: { email?: string; mobile?: string; excludeId?: string }): Promise<{ setting: { duplicateCheck: string; matchEmail: boolean; matchMobile: boolean }; matches: Array<{ id: string; customerNumber: string; name: string; email: string; mobile: string }> }> => {
    const p = new URLSearchParams(); if (q.email) p.set('email', q.email); if (q.mobile) p.set('mobile', q.mobile); if (q.excludeId) p.set('excludeId', q.excludeId);
    return req(`/api/customers/check/duplicate?${p.toString()}`);
  },
  searchCustomers: (q: string, excludeId?: string): Promise<Array<{ id: string; customerNumber: string; name: string; email: string; mobile: string; address?: string }>> =>
    req(`/api/customers/search/find?q=${encodeURIComponent(q)}${excludeId ? `&excludeId=${excludeId}` : ''}`),
  customerSettings: (): Promise<{ duplicateCheck: string; matchEmail: boolean; matchMobile: boolean }> => req('/api/customers/settings'),
  updateCustomerSettings: (dto: any) => req('/api/customers/settings', { method: 'PATCH', body: JSON.stringify(dto) }),
  customerProperties: (id: string) => req(`/api/customers/${id}/properties`),
  // Resolve assessment ↔ property ↔ customer(owner/ratepayer) from any one of them,
  // so picking one entity can auto-fill the linked others.
  resolveLinks: (p: { assessmentId?: string; propertyId?: string; customerId?: string }): Promise<{ assessment: any; property: any; customer: any; owners: any[]; ownership: string | null }> => {
    const qs = new URLSearchParams(); Object.entries(p).forEach(([k, v]) => v && qs.set(k, String(v)));
    return req(`/api/properties/links?${qs.toString()}`);
  },
  addCustomerProperty: (id: string, dto: any) => req(`/api/customers/${id}/properties`, { method: 'POST', body: JSON.stringify(dto) }),
  // Resident "Add a property" claims (staff review + link).
  customerPropertyClaims: (status?: string): Promise<any[]> => req(`/api/customers/property-claims${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  resolvePropertyClaim: (id: string, dto: any) => req(`/api/customers/property-claims/${id}/resolve`, { method: 'POST', body: JSON.stringify(dto) }),
  /** A resident's pensioner concession claim, sent from the app (0453). */
  concessionClaims: (q: { status?: string; customerId?: string } = {}) => req(`/api/customers/concession-claims?${new URLSearchParams(Object.entries(q).filter(([, v]) => !!v) as any)}`),
  decideConcessionClaim: (id: string, dto: { decision: 'approve' | 'decline'; note?: string }) => req(`/api/customers/concession-claims/${id}/decide`, { method: 'POST', body: JSON.stringify(dto) }),
  // Properties residents linked themselves (migration 0325).
  // The audit trail (migration 0326).
  auditEntries: (q: Record<string, string>): Promise<{ rows: any[]; total: number; limit: number; offset: number }> => req(`/api/audit-trail/entries?${new URLSearchParams(q).toString()}`),
  auditTables: (): Promise<any[]> => req('/api/audit-trail/tables'),
  auditUsers: (): Promise<any[]> => req('/api/audit-trail/users'),
  auditHistory: (table: string, recordId: string): Promise<any[]> => req(`/api/audit-trail/history/${encodeURIComponent(table)}/${encodeURIComponent(recordId)}`),
  auditReports: (): Promise<any[]> => req('/api/audit-trail/reports'),
  auditReport: (key: string, q: Record<string, string>): Promise<any> => req(`/api/audit-trail/reports/${key}?${new URLSearchParams(q).toString()}`),
  auditIntegrity: (): Promise<any> => req('/api/audit-trail/integrity'),
  auditSeal: (): Promise<{ sealed: number }> => req('/api/audit-trail/seal', { method: 'POST' }),
  auditAccessLog: (): Promise<any[]> => req('/api/audit-trail/access-log'),
  residentPropertyLinks: (queue?: string): Promise<any[]> => req(`/api/customers/resident-links${queue ? `?queue=${encodeURIComponent(queue)}` : ''}`),
  residentLinkSettings: (): Promise<any> => req('/api/customers/resident-links/settings'),
  saveResidentLinkSettings: (dto: any): Promise<any> => req('/api/customers/resident-links/settings', { method: 'PATCH', body: JSON.stringify(dto) }),
  residentLinkOwnersOfRecord: (propertyId: string): Promise<{ owners: any[]; assessments: any[] }> => req(`/api/customers/resident-links/owners-of-record/${propertyId}`),
  residentLinkEvents: (id: string): Promise<any[]> => req(`/api/customers/resident-links/${id}/events`),
  residentLinkAct: (id: string, dto: any): Promise<any> => req(`/api/customers/resident-links/${id}/act`, { method: 'POST', body: JSON.stringify(dto) }),
  /**
   * The ONE soft path for a customer's property link, and the reason it is one
   * and not three. `PATCH .../end` and `DELETE .../properties/:rid` were the
   * same act spelled two other ways: both set is_current=false and end_date to
   * today, one of them behind a DELETE verb that deleted nothing, and both
   * reported success for a link id that did not exist. This one is reversible,
   * which is what makes it the keeper: tick the link current again and the end
   * date clears. Their routes are gone; do not reintroduce a second spelling.
   */
  updateCustomerPropertyLink: (rid: string, dto: any) => req(`/api/customers/property-links/${rid}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  /** A genuine hard delete, and a different act: a link keyed against the wrong
   *  customer, which never happened and should leave no dated history behind. */
  removeCustomerPropertyLink: (rid: string) => req(`/api/customers/property-links/${rid}`, { method: 'DELETE' }),
  // Utilities, Registry & Enterprises (Changes for Claude v4, narrowed 15 November).
  csvcDashboard: () => req('/api/council-services/dashboard'),
  csvcTypes: () => req('/api/council-services/types'),
  csvcCreateType: (b: any) => req('/api/council-services/types', { method: 'POST', body: JSON.stringify(b) }),
  csvcUpdateType: (id: string, b: any) => req(`/api/council-services/types/${id}`, { method: 'PUT', body: JSON.stringify(b) }),
  csvcConfirmType: (id: string) => req(`/api/council-services/types/${id}/confirm`, { method: 'POST', body: '{}' }),
  csvcPacks: () => req('/api/council-services/packs'),
  csvcLoadPack: (code: string) => req(`/api/council-services/packs/${encodeURIComponent(code)}/load`, { method: 'POST', body: '{}' }),
  csvcRecords: (q: { typeId?: string; status?: string; group?: string } = {}) => req(`/api/council-services/records?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as any).toString()}`),
  // Languages (22).
  i18nMe: () => req('/api/i18n/me'),
  i18nSetMe: (language: string) => req('/api/i18n/me', { method: 'PUT', body: JSON.stringify({ language }) }),
  i18nAdminLanguages: () => req('/api/i18n/admin/languages'),
  i18nAdminSave: (code: string, b: any) => req(`/api/i18n/admin/languages/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  i18nAdminPrefill: (code: string) => req(`/api/i18n/admin/languages/${encodeURIComponent(code)}/prefill`, { method: 'POST', body: '{}' }),
  /* Build 58 (Changes v18): translation packs, and every offered language in one press. */
  i18nAdminPrefillAll: () => req('/api/i18n/admin/prefill-all', { method: 'POST', body: '{}' }),
  i18nAdminExportPack: (code: string) => req(`/api/i18n/admin/languages/${encodeURIComponent(code)}/pack`),
  i18nAdminImportPack: (code: string, pack: any) => req(`/api/i18n/admin/languages/${encodeURIComponent(code)}/pack`, { method: 'POST', body: JSON.stringify(pack) }),
  i18nAdminStop: (code: string) => req(`/api/i18n/admin/languages/${encodeURIComponent(code)}/stop`, { method: 'POST', body: '{}' }),
  i18nAdminList: (code: string, q?: string) => req(`/api/i18n/admin/languages/${encodeURIComponent(code)}/translations${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  i18nAdminCorrect: (code: string, b: any) => req(`/api/i18n/admin/languages/${encodeURIComponent(code)}/translations`, { method: 'POST', body: JSON.stringify(b) }),
  // Animal changes from the app and assisted bin services (21d).
  aqRules: () => req('/api/animal-requests/rules'),
  aqSaveRule: (code: string, b: any) => req(`/api/animal-requests/rules/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  aqConfirmRule: (code: string) => req(`/api/animal-requests/rules/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: '{}' }),
  aqList: (status?: string) => req(`/api/animal-requests${status ? `?status=${status}` : ''}`),
  aqComplete: (id: string, b: any) => req(`/api/animal-requests/${id}/complete`, { method: 'POST', body: JSON.stringify(b) }),
  aqDecline: (id: string, b: any) => req(`/api/animal-requests/${id}/decline`, { method: 'POST', body: JSON.stringify(b) }),
  abRules: () => req('/api/assisted-bins/rules'),
  abSaveRule: (code: string, b: any) => req(`/api/assisted-bins/rules/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  abConfirmRule: (code: string) => req(`/api/assisted-bins/rules/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: '{}' }),
  abList: (status?: string) => req(`/api/assisted-bins${status ? `?status=${status}` : ''}`),
  abDecide: (id: string, b: any) => req(`/api/assisted-bins/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  // Speakers, claims, volunteering, plaques, impounded goods and vehicle surrenders (21c).
  spkRules: () => req('/api/gov-speakers/rules'),
  spkSaveRule: (code: string, b: any) => req(`/api/gov-speakers/rules/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  spkConfirmRule: (code: string) => req(`/api/gov-speakers/rules/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: '{}' }),
  spkMeetings: () => req('/api/gov-speakers/meetings'),
  spkList: (meetingId?: string) => req(`/api/gov-speakers${meetingId ? `?meetingId=${meetingId}` : ''}`),
  spkRegister: (b: any) => req('/api/gov-speakers', { method: 'POST', body: JSON.stringify(b) }),
  spkDecide: (id: string, b: any) => req(`/api/gov-speakers/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  spkWithdraw: (id: string) => req(`/api/gov-speakers/${id}/withdraw`, { method: 'POST', body: '{}' }),
  clmList: (status?: string) => req(`/api/council-claims${status ? `?status=${status}` : ''}`),
  clmLodge: (b: any) => req('/api/council-claims', { method: 'POST', body: JSON.stringify(b) }),
  clmProgress: (id: string, b: any) => req(`/api/council-claims/${id}/progress`, { method: 'POST', body: JSON.stringify(b) }),
  clmDecide: (id: string, b: any) => req(`/api/council-claims/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  volPrograms: () => req('/api/volunteering/programs'),
  volSaveProgram: (b: any) => req('/api/volunteering/programs', { method: 'POST', body: JSON.stringify(b) }),
  volApps: (status?: string) => req(`/api/volunteering/applications${status ? `?status=${status}` : ''}`),
  volDecide: (id: string, b: any) => req(`/api/volunteering/applications/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  plqList: (status?: string) => req(`/api/plaque-nominations${status ? `?status=${status}` : ''}`),
  plqDecide: (id: string, b: any) => req(`/api/plaque-nominations/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  impRules: () => req('/api/impounded/rules'),
  impSaveRule: (code: string, b: any) => req(`/api/impounded/rules/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  impConfirmRule: (code: string) => req(`/api/impounded/rules/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: '{}' }),
  impList: (status?: string) => req(`/api/impounded${status ? `?status=${status}` : ''}`),
  impRecord: (b: any) => req('/api/impounded', { method: 'POST', body: JSON.stringify(b) }),
  impOwner: (id: string, b: any) => req(`/api/impounded/${id}/owner`, { method: 'POST', body: JSON.stringify(b) }),
  impClaim: (id: string, b: any) => req(`/api/impounded/${id}/claim`, { method: 'POST', body: JSON.stringify(b) }),
  impApprove: (id: string, b: any) => req(`/api/impounded/${id}/approve-release`, { method: 'POST', body: JSON.stringify(b) }),
  impReleased: (id: string, b: any) => req(`/api/impounded/${id}/released`, { method: 'POST', body: JSON.stringify(b) }),
  impDispose: (id: string, b: any) => req(`/api/impounded/${id}/dispose`, { method: 'POST', body: JSON.stringify(b) }),
  vsList: (status?: string) => req(`/api/impounded/surrenders${status ? `?status=${status}` : ''}`),
  vsDecide: (id: string, b: any) => req(`/api/impounded/surrenders/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  // Certificate orders, street numbering and information access (21b).
  piRules: () => req('/api/certificate-orders/rules'),
  piSaveRule: (code: string, b: any) => req(`/api/certificate-orders/rules/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  piConfirmRule: (code: string) => req(`/api/certificate-orders/rules/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: '{}' }),
  piDashboard: () => req('/api/certificate-orders/dashboard'),
  coTypes: () => req('/api/certificate-orders/types'),
  coSaveType: (code: string, b: any) => req(`/api/certificate-orders/types/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  coList: (status?: string) => req(`/api/certificate-orders${status ? `?status=${status}` : ''}`),
  coGet: (id: string) => req(`/api/certificate-orders/${id}`),
  coPlace: (b: any) => req('/api/certificate-orders', { method: 'POST', body: JSON.stringify(b) }),
  coIssue: (id: string, b: any) => req(`/api/certificate-orders/${id}/issue`, { method: 'POST', body: JSON.stringify(b) }),
  coSent: (id: string, b: any) => req(`/api/certificate-orders/${id}/sent`, { method: 'POST', body: JSON.stringify(b) }),
  coCancel: (id: string, b: any) => req(`/api/certificate-orders/${id}/cancel`, { method: 'POST', body: JSON.stringify(b) }),
  anList: (status?: string) => req(`/api/address-requests${status ? `?status=${status}` : ''}`),
  anGet: (id: string) => req(`/api/address-requests/${id}`),
  anLodge: (b: any) => req('/api/address-requests', { method: 'POST', body: JSON.stringify(b) }),
  anAllocate: (id: string, b: any) => req(`/api/address-requests/${id}/allocate`, { method: 'POST', body: JSON.stringify(b) }),
  anRefuse: (id: string, b: any) => req(`/api/address-requests/${id}/refuse`, { method: 'POST', body: JSON.stringify(b) }),
  anWithdraw: (id: string) => req(`/api/address-requests/${id}/withdraw`, { method: 'POST', body: '{}' }),
  gipaList: (status?: string) => req(`/api/gipa${status ? `?status=${status}` : ''}`),
  gipaGet: (id: string) => req(`/api/gipa/${id}`),
  gipaLodge: (b: any) => req('/api/gipa', { method: 'POST', body: JSON.stringify(b) }),
  gipaReview: (id: string, b: any) => req(`/api/gipa/${id}/review`, { method: 'POST', body: JSON.stringify(b) }),
  gipaConsult: (id: string) => req(`/api/gipa/${id}/consult`, { method: 'POST', body: '{}' }),
  gipaExtend: (id: string, b: any) => req(`/api/gipa/${id}/extend`, { method: 'POST', body: JSON.stringify(b) }),
  gipaDecide: (id: string, b: any) => req(`/api/gipa/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  gipaInvalid: (id: string, b: any) => req(`/api/gipa/${id}/invalid`, { method: 'POST', body: JSON.stringify(b) }),
  gipaWithdraw: (id: string) => req(`/api/gipa/${id}/withdraw`, { method: 'POST', body: '{}' }),
  gipaDisclosureLog: () => req('/api/gipa/disclosure-log'),
  // Reviews of determination and bond refund claims (21a).
  prDashboard: () => req('/api/permit-reviews/dashboard'),
  prRules: () => req('/api/permit-reviews/rules'),
  prSaveRule: (code: string, b: any) => req(`/api/permit-reviews/rules/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  prConfirmRule: (code: string) => req(`/api/permit-reviews/rules/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: '{}' }),
  prReviewable: (permitId: string) => req(`/api/permit-reviews/permits/${permitId}/reviewable`),
  prRequest: (permitId: string, b: any) => req(`/api/permit-reviews/permits/${permitId}`, { method: 'POST', body: JSON.stringify(b) }),
  prList: (status?: string) => req(`/api/permit-reviews${status ? `?status=${status}` : ''}`),
  prGet: (id: string) => req(`/api/permit-reviews/${id}`),
  prDecide: (id: string, b: any) => req(`/api/permit-reviews/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  prWithdraw: (id: string) => req(`/api/permit-reviews/${id}/withdraw`, { method: 'POST', body: '{}' }),
  bcList: (status?: string) => req(`/api/bond-claims${status ? `?status=${status}` : ''}`),
  bcGet: (id: string) => req(`/api/bond-claims/${id}`),
  bcLodge: (holdingId: string, b: any) => req(`/api/bond-claims/holdings/${holdingId}`, { method: 'POST', body: JSON.stringify(b) }),
  bcInspect: (id: string, b: any) => req(`/api/bond-claims/${id}/inspection`, { method: 'POST', body: JSON.stringify(b) }),
  bcRefund: (id: string, b: any) => req(`/api/bond-claims/${id}/refund`, { method: 'POST', body: JSON.stringify(b) }),
  bcDecline: (id: string, b: any) => req(`/api/bond-claims/${id}/decline`, { method: 'POST', body: JSON.stringify(b) }),
  // Council enterprise services (20b).
  esDashboard: () => req('/api/enterprise-services/dashboard'),
  esRates: () => req('/api/enterprise-services/rates'),
  esSaveRate: (code: string, b: any) => req(`/api/enterprise-services/rates/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  esConfirmRate: (code: string) => req(`/api/enterprise-services/rates/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: '{}' }),
  esCalls: () => req('/api/enterprise-services/calls'),
  esCall: (id: string) => req(`/api/enterprise-services/calls/${id}`),
  esSchedule: (b: any) => req('/api/enterprise-services/calls', { method: 'POST', body: JSON.stringify(b) }),
  esConsign: (id: string, b: any) => req(`/api/enterprise-services/calls/${id}/consignments`, { method: 'POST', body: JSON.stringify(b) }),
  esConsignStatus: (id: string, b: any) => req(`/api/enterprise-services/consignments/${id}/status`, { method: 'POST', body: JSON.stringify(b) }),
  esCallStatus: (id: string, b: any) => req(`/api/enterprise-services/calls/${id}/status`, { method: 'POST', body: JSON.stringify(b) }),
  esComplete: (id: string) => req(`/api/enterprise-services/calls/${id}/complete`, { method: 'POST', body: '{}' }),
  esMovements: () => req('/api/enterprise-services/movements'),
  esMovement: (id: string) => req(`/api/enterprise-services/movements/${id}`),
  esLand: (b: any) => req('/api/enterprise-services/movements', { method: 'POST', body: JSON.stringify(b) }),
  esDepart: (id: string, b: any) => req(`/api/enterprise-services/movements/${id}/depart`, { method: 'POST', body: JSON.stringify(b) }),
  esRadioSchedule: (day: string) => req(`/api/enterprise-services/radio/schedule?day=${day}`),
  esRadioQuote: (b: any) => req('/api/enterprise-services/radio/quote', { method: 'POST', body: JSON.stringify(b) }),
  esRadio: (status?: string) => req(`/api/enterprise-services/radio${status ? `?status=${status}` : ''}`),
  esRadioOne: (id: string) => req(`/api/enterprise-services/radio/${id}`),
  esRadioBook: (b: any) => req('/api/enterprise-services/radio', { method: 'POST', body: JSON.stringify(b) }),
  esRadioDecide: (id: string, b: any) => req(`/api/enterprise-services/radio/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  esRadioCancel: (id: string, b: any) => req(`/api/enterprise-services/radio/${id}/cancel`, { method: 'POST', body: JSON.stringify(b) }),
  // Council enterprise sales from stock (20a).
  entDashboard: () => req('/api/enterprise-sales/dashboard'),
  entOutlets: () => req('/api/enterprise-sales/outlets'),
  entSaveOutlet: (code: string, b: any) => req(`/api/enterprise-sales/outlets/${code}`, { method: 'PUT', body: JSON.stringify(b) }),
  entPrices: (code: string) => req(`/api/enterprise-sales/outlets/${code}/prices`),
  entSavePrice: (code: string, item: string, b: any) => req(`/api/enterprise-sales/outlets/${code}/prices/${item}`, { method: 'PUT', body: JSON.stringify(b) }),
  entConfirmPrice: (code: string, item: string) => req(`/api/enterprise-sales/outlets/${code}/prices/${item}/confirm`, { method: 'POST', body: '{}' }),
  entSell: (code: string, b: any) => req(`/api/enterprise-sales/outlets/${code}/sales`, { method: 'POST', body: JSON.stringify(b) }),
  entAccounts: (outlet?: string) => req(`/api/enterprise-sales/accounts${outlet ? `?outlet=${outlet}` : ''}`),
  entAccount: (id: string) => req(`/api/enterprise-sales/accounts/${id}`),
  entOpenAccount: (b: any) => req('/api/enterprise-sales/accounts', { method: 'POST', body: JSON.stringify(b) }),
  entAccountStatus: (id: string, b: any) => req(`/api/enterprise-sales/accounts/${id}/status`, { method: 'POST', body: JSON.stringify(b) }),
  entStatements: (b: any) => req('/api/enterprise-sales/statements', { method: 'POST', body: JSON.stringify(b) }),
  entSales: (outlet?: string) => req(`/api/enterprise-sales/sales${outlet ? `?outlet=${outlet}` : ''}`),
  entSale: (id: string) => req(`/api/enterprise-sales/sales/${id}`),
  entOrders: (status?: string) => req(`/api/enterprise-sales/orders${status ? `?status=${status}` : ''}`),
  entOrder: (id: string) => req(`/api/enterprise-sales/orders/${id}`),
  entPlaceOrder: (b: any) => req('/api/enterprise-sales/orders', { method: 'POST', body: JSON.stringify(b) }),
  entOrderReady: (id: string, b: any) => req(`/api/enterprise-sales/orders/${id}/ready`, { method: 'POST', body: JSON.stringify(b) }),
  entCollect: (id: string) => req(`/api/enterprise-sales/orders/${id}/collect`, { method: 'POST', body: '{}' }),
  entCancelOrder: (id: string, b: any) => req(`/api/enterprise-sales/orders/${id}/cancel`, { method: 'POST', body: JSON.stringify(b) }),
  // Workers compensation (19b).
  wcDashboard: () => req('/api/workers-comp/dashboard'),
  wcIndustries: () => req('/api/workers-comp/industries'),
  wcRates: (year: string) => req(`/api/workers-comp/rates?year=${encodeURIComponent(year)}`),
  wcSaveRate: (year: string, ind: string, b: any) => req(`/api/workers-comp/rates/${encodeURIComponent(year)}/${encodeURIComponent(ind)}`, { method: 'PUT', body: JSON.stringify(b) }),
  wcConfirmRate: (year: string, ind: string) => req(`/api/workers-comp/rates/${encodeURIComponent(year)}/${encodeURIComponent(ind)}/confirm`, { method: 'POST', body: '{}' }),
  wcSettings: () => req('/api/workers-comp/settings'),
  wcSaveSetting: (code: string, b: any) => req(`/api/workers-comp/settings/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  wcConfirmSetting: (code: string) => req(`/api/workers-comp/settings/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: '{}' }),
  wcDue: () => req('/api/workers-comp/due'),
  wcEmployers: () => req('/api/workers-comp/employers'),
  wcEmployer: (id: string) => req(`/api/workers-comp/employers/${id}`),
  wcRegister: (b: any) => req('/api/workers-comp/employers', { method: 'POST', body: JSON.stringify(b) }),
  wcEmployerStatus: (id: string, b: any) => req(`/api/workers-comp/employers/${id}/status`, { method: 'POST', body: JSON.stringify(b) }),
  wcOpenPolicy: (id: string, b: any) => req(`/api/workers-comp/employers/${id}/policies`, { method: 'POST', body: JSON.stringify(b) }),
  wcDeclare: (policyId: string, b: any) => req(`/api/workers-comp/policies/${policyId}/declare`, { method: 'POST', body: JSON.stringify(b) }),
  wcClaims: (status?: string) => req(`/api/workers-comp/claims${status ? `?status=${status}` : ''}`),
  wcClaim: (id: string) => req(`/api/workers-comp/claims/${id}`),
  wcLodge: (b: any) => req('/api/workers-comp/claims', { method: 'POST', body: JSON.stringify(b) }),
  wcDecide: (id: string, b: any) => req(`/api/workers-comp/claims/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  wcPay: (id: string, b: any) => req(`/api/workers-comp/claims/${id}/payments`, { method: 'POST', body: JSON.stringify(b) }),
  wcClose: (id: string, b: any) => req(`/api/workers-comp/claims/${id}/close`, { method: 'POST', body: JSON.stringify(b) }),
  // Business names and liquor licences (19a).
  bnDashboard: () => req('/api/business-names/dashboard'),
  bnAvailable: (name: string) => req(`/api/business-names/available?name=${encodeURIComponent(name)}`),
  bnFees: () => req('/api/business-names/fees'),
  bnSaveFee: (code: string, b: any) => req(`/api/business-names/fees/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  bnConfirmFee: (code: string) => req(`/api/business-names/fees/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: '{}' }),
  bnList: (status?: string) => req(`/api/business-names${status ? `?status=${status}` : ''}`),
  bnGet: (id: string) => req(`/api/business-names/${id}`),
  bnApply: (b: any) => req('/api/business-names', { method: 'POST', body: JSON.stringify(b) }),
  bnDecide: (id: string, b: any) => req(`/api/business-names/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  bnRenew: (id: string, b: any) => req(`/api/business-names/${id}/renew`, { method: 'POST', body: JSON.stringify(b) }),
  bnHolder: (id: string, b: any) => req(`/api/business-names/${id}/holder`, { method: 'POST', body: JSON.stringify(b) }),
  bnCancel: (id: string, b: any) => req(`/api/business-names/${id}/cancel`, { method: 'POST', body: JSON.stringify(b) }),
  liqList: () => req('/api/liquor-licences'),
  liqGet: (id: string) => req(`/api/liquor-licences/${id}`),
  liqIssue: (b: any) => req('/api/liquor-licences', { method: 'POST', body: JSON.stringify(b) }),
  liqRenew: (id: string) => req(`/api/liquor-licences/${id}/renew`, { method: 'POST', body: '{}' }),
  liqNominee: (id: string, b: any) => req(`/api/liquor-licences/${id}/nominee`, { method: 'POST', body: JSON.stringify(b) }),
  liqCondition: (id: string, b: any) => req(`/api/liquor-licences/${id}/conditions`, { method: 'POST', body: JSON.stringify(b) }),
  liqRemoveCondition: (id: string, b: any) => req(`/api/liquor-licences/conditions/${id}/remove`, { method: 'POST', body: JSON.stringify(b) }),
  liqInspect: (id: string, b: any) => req(`/api/liquor-licences/${id}/inspections`, { method: 'POST', body: JSON.stringify(b) }),
  liqRectified: (id: string, b: any) => req(`/api/liquor-licences/inspections/${id}/rectified`, { method: 'POST', body: JSON.stringify(b) }),
  liqStatus: (id: string, b: any) => req(`/api/liquor-licences/${id}/status`, { method: 'POST', body: JSON.stringify(b) }),
  // Driver licences and photo identity cards (18b).
  dlDashboard: () => req('/api/driver-licences/dashboard'),
  dlFees: () => req('/api/driver-licences/fees'),
  dlSaveFee: (code: string, b: any) => req(`/api/driver-licences/fees/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  dlConfirmFee: (code: string) => req(`/api/driver-licences/fees/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: '{}' }),
  dlRecordTest: (b: any) => req('/api/driver-licences/tests', { method: 'POST', body: JSON.stringify(b) }),
  dlLicences: () => req('/api/driver-licences/licences'),
  dlLicence: (id: string) => req(`/api/driver-licences/licences/${id}`),
  dlIssue: (b: any) => req('/api/driver-licences/licences', { method: 'POST', body: JSON.stringify(b) }),
  dlAddClass: (id: string, b: any) => req(`/api/driver-licences/licences/${id}/classes`, { method: 'POST', body: JSON.stringify(b) }),
  dlRenew: (id: string, b: any) => req(`/api/driver-licences/licences/${id}/renew`, { method: 'POST', body: JSON.stringify(b) }),
  dlDemerit: (id: string, b: any) => req(`/api/driver-licences/licences/${id}/demerits`, { method: 'POST', body: JSON.stringify(b) }),
  dlSuspend: (id: string, b: any) => req(`/api/driver-licences/licences/${id}/suspend`, { method: 'POST', body: JSON.stringify(b) }),
  dlCancel: (id: string, b: any) => req(`/api/driver-licences/licences/${id}/cancel`, { method: 'POST', body: JSON.stringify(b) }),
  dlPrintCard: (id: string, b: any) => req(`/api/driver-licences/licences/${id}/card`, { method: 'POST', body: JSON.stringify(b) }),
  dlPhotoCards: () => req('/api/driver-licences/photo-cards'),
  dlIssuePhotoCard: (b: any) => req('/api/driver-licences/photo-cards', { method: 'POST', body: JSON.stringify(b) }),
  dlReplacePhotoCard: (id: string) => req(`/api/driver-licences/photo-cards/${id}/replace`, { method: 'POST', body: '{}' }),
  // The motor vehicle registry (18a).
  mvDashboard: () => req('/api/motor-vehicles/dashboard'),
  mvDue: (days = 30) => req(`/api/motor-vehicles/due?days=${days}`),
  mvVehicles: () => req('/api/motor-vehicles/vehicles'),
  mvVehicle: (id: string) => req(`/api/motor-vehicles/vehicles/${id}`),
  mvQuote: (id: string, term: number) => req(`/api/motor-vehicles/vehicles/${id}/quote?term=${term}`),
  mvCreateVehicle: (b: any) => req('/api/motor-vehicles/vehicles', { method: 'POST', body: JSON.stringify(b) }),
  mvInspect: (id: string, b: any) => req(`/api/motor-vehicles/vehicles/${id}/inspections`, { method: 'POST', body: JSON.stringify(b) }),
  mvRegister: (id: string, b: any) => req(`/api/motor-vehicles/vehicles/${id}/register`, { method: 'POST', body: JSON.stringify(b) }),
  mvTransfer: (id: string, b: any) => req(`/api/motor-vehicles/vehicles/${id}/transfer`, { method: 'POST', body: JSON.stringify(b) }),
  mvCancel: (regId: string, b: any) => req(`/api/motor-vehicles/registrations/${regId}/cancel`, { method: 'POST', body: JSON.stringify(b) }),
  mvPlates: () => req('/api/motor-vehicles/plates'),
  mvAddPlates: (b: any) => req('/api/motor-vehicles/plates', { method: 'POST', body: JSON.stringify(b) }),
  mvFees: () => req('/api/motor-vehicles/fees'),
  mvSaveFee: (code: string, b: any) => req(`/api/motor-vehicles/fees/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(b) }),
  mvConfirmFee: (code: string) => req(`/api/motor-vehicles/fees/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: '{}' }),
  // The land titles register (17a).
  ltDashboard: () => req('/api/land-titles/dashboard'),
  ltTitles: (q?: string) => req(`/api/land-titles/titles${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  ltTitle: (id: string) => req(`/api/land-titles/titles/${id}`),
  ltCreateTitle: (b: any) => req('/api/land-titles/titles', { method: 'POST', body: JSON.stringify(b) }),
  ltTitleStatus: (id: string, b: any) => req(`/api/land-titles/titles/${id}/status`, { method: 'POST', body: JSON.stringify(b) }),
  ltDealings: (status?: string) => req(`/api/land-titles/dealings${status ? `?status=${status}` : ''}`),
  ltDealing: (id: string) => req(`/api/land-titles/dealings/${id}`),
  ltLodge: (b: any) => req('/api/land-titles/dealings', { method: 'POST', body: JSON.stringify(b) }),
  ltRegister: (id: string, b: any) => req(`/api/land-titles/dealings/${id}/register`, { method: 'POST', body: JSON.stringify(b) }),
  ltRequisition: (id: string, note: string) => req(`/api/land-titles/dealings/${id}/requisition`, { method: 'POST', body: JSON.stringify({ note }) }),
  ltAnswered: (id: string) => req(`/api/land-titles/dealings/${id}/answered`, { method: 'POST', body: '{}' }),
  ltReject: (id: string, note: string) => req(`/api/land-titles/dealings/${id}/reject`, { method: 'POST', body: JSON.stringify({ note }) }),
  ltWithdraw: (id: string) => req(`/api/land-titles/dealings/${id}/withdraw`, { method: 'POST', body: '{}' }),
  ltSearches: (status?: string) => req(`/api/land-titles/searches${status ? `?status=${status}` : ''}`),
  ltSearch: (id: string) => req(`/api/land-titles/searches/${id}`),
  ltRequestSearch: (b: any) => req('/api/land-titles/searches', { method: 'POST', body: JSON.stringify(b) }),
  ltIssueSearch: (id: string) => req(`/api/land-titles/searches/${id}/issue`, { method: 'POST', body: '{}' }),
  ltRefuseSearch: (id: string, note: string) => req(`/api/land-titles/searches/${id}/refuse`, { method: 'POST', body: JSON.stringify({ note }) }),
  ltFees: () => req('/api/land-titles/fees'),
  ltSaveFee: (kind: string, b: any) => req(`/api/land-titles/fees/${kind}`, { method: 'PUT', body: JSON.stringify(b) }),
  ltConfirmFee: (kind: string) => req(`/api/land-titles/fees/${kind}/confirm`, { method: 'POST', body: '{}' }),
  // Applications from the resident app (16 November): one queue per owning module.
  resAppsList: (queue: string, status?: string) => req(`${RES_APP_BASE[queue]}${status ? `?status=${status}` : ''}`),
  resAppGet: (queue: string, id: string) => req(`${RES_APP_BASE[queue]}/${id}`),
  resAppApprove: (queue: string, id: string, b: any) => req(`${RES_APP_BASE[queue]}/${id}/approve`, { method: 'POST', body: JSON.stringify(b) }),
  resAppDecline: (queue: string, id: string, reason: string) => req(`${RES_APP_BASE[queue]}/${id}/decline`, { method: 'POST', body: JSON.stringify({ reason }) }),
  csvcDue: (days = 30) => req(`/api/council-services/due?days=${days}`),
  csvcRecord: (id: string) => req(`/api/council-services/records/${id}`),
  csvcCreateRecord: (b: any) => req('/api/council-services/records', { method: 'POST', body: JSON.stringify(b) }),
  csvcDecide: (id: string, b: any) => req(`/api/council-services/records/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  csvcStatus: (id: string, b: any) => req(`/api/council-services/records/${id}/status`, { method: 'POST', body: JSON.stringify(b) }),
  csvcRenew: (id: string) => req(`/api/council-services/records/${id}/renew`, { method: 'POST', body: '{}' }),
  csvcFee: (id: string) => req(`/api/council-services/records/${id}/fee`, { method: 'POST', body: '{}' }),
  csvcReading: (id: string, b: any) => req(`/api/council-services/records/${id}/readings`, { method: 'POST', body: JSON.stringify(b) }),
  csvcRuns: () => req('/api/council-services/runs'),
  csvcPreviewRun: (b: any) => req('/api/council-services/runs/preview', { method: 'POST', body: JSON.stringify(b) }),
  csvcRun: (b: any) => req('/api/council-services/runs', { method: 'POST', body: JSON.stringify(b) }),
  // Possible duplicate customers (Changes for Claude v4).
  duplicateCustomers: (minScore = 0) => req(`/api/customers/duplicates/report?minScore=${minScore}`),
  mergeDuplicateGroups: (groups: Array<{ survivorId: string; sourceIds: string[] }>) => req('/api/customers/duplicates/merge', { method: 'POST', body: JSON.stringify({ groups }) }),
  markNotDuplicates: (ids: string[], reason?: string) => req('/api/customers/duplicates/not-duplicates', { method: 'POST', body: JSON.stringify({ ids, reason }) }),
  mergeCustomers: (survivorId: string, sourceIds: string[]) => req(`/api/customers/${survivorId}/merge`, { method: 'POST', body: JSON.stringify({ sourceIds }) }),
  customerFinancialPosition: (id: string): Promise<any> => req(`/api/customers/${id}/financial-position`),
  customerPayments: (id: string): Promise<any> => req(`/api/customers/${id}/payments`),
  setCustomerFlags: (id: string, flags: { isCouncillor?: boolean; isMayor?: boolean }) => req(`/api/customers/${id}/flags`, { method: 'PATCH', body: JSON.stringify(flags) }),
  sendCustomerSms: (id: string, body: string) => req(`/api/customers/${id}/sms`, { method: 'POST', body: JSON.stringify({ body }) }),
  generateCustomerPassword: (id: string): Promise<{ email: string; password: string; created: boolean }> => req(`/api/customers/${id}/portal-password`, { method: 'POST' }),
  sendCustomerPasswordLink: (id: string): Promise<{ sent: boolean; to: string; created: boolean; expiresAt: string; expiresInHours: number }> => req(`/api/customers/${id}/portal-password-link`, { method: 'POST' }),
  /** Clear a resident's second factor from the customer record. The only way
   *  back into an account whose phone and recovery codes are both gone: the
   *  resident app has no self-service route to this, deliberately, because the
   *  identity check is the officer looking at the person in front of them. The
   *  endpoint logs it and tells the resident. */
  resetCustomerPortalMfa: (id: string): Promise<{ ok: boolean }> => req(`/api/customers/${id}/portal-mfa-reset`, { method: 'POST' }),
  customerDirectDebits: (id: string): Promise<any[]> => req(`/api/customers/${id}/direct-debits`),
  addCustomerDirectDebit: (id: string, dto: any) => req(`/api/customers/${id}/direct-debits`, { method: 'POST', body: JSON.stringify(dto) }),
  cancelCustomerDirectDebit: (ddId: string) => req(`/api/customers/direct-debits/${ddId}`, { method: 'DELETE' }),
  customerRates: (id: string): Promise<any> => req(`/api/customers/${id}/rates`),
  customerApplications: (id: string): Promise<any> => req(`/api/customers/${id}/applications`),
  customerContacts: (id: string): Promise<any[]> => req(`/api/customers/${id}/contacts`),
  customerSaveContact: (id: string, dto: any) => req(`/api/customers/${id}/contacts`, { method: 'POST', body: JSON.stringify(dto) }),
  customerDeleteContact: (cid: string) => req(`/api/customers/contacts/${cid}`, { method: 'DELETE' }),
  customerMatch: (keepId: string, deleteId: string): Promise<{ score: number; level: string; signals: Array<{ label: string; matched: boolean; detail: string; weight: number }>; keep: any; delete: any }> =>
    req(`/api/customers/match?keep=${keepId}&delete=${deleteId}`),
  // property search for linking — returns property id + address via the grid
  findProperties: async (q: string): Promise<Array<{ id: string; address: string }>> => {
    const g = await req(`/api/grid/ALL_PROPERTIES?f_formatted_address=${encodeURIComponent(q)}`);
    return (g.rows || []).slice(0, 10).map((r: any) => ({ id: r.id, address: r.formatted_address }));
  },

  // ---- Rates module ----
  rateYears: (): Promise<any[]> => req('/api/rates/years'),
  saveRateYear: (dto: any) => req('/api/rates/years', { method: 'POST', body: JSON.stringify(dto) }),
  deleteRateYear: (id: string) => req(`/api/rates/years/${id}`, { method: 'DELETE' }),
  rateCategories: (): Promise<any[]> => req('/api/rates/categories'),
  saveRateCategory: (dto: any) => req('/api/rates/categories', { method: 'POST', body: JSON.stringify(dto) }),
  deleteRateCategory: (id: string) => req(`/api/rates/categories/${id}`, { method: 'DELETE' }),
  rateZones: (): Promise<any[]> => req('/api/rates/zones'),
  saveRateZone: (dto: any) => req('/api/rates/zones', { method: 'POST', body: JSON.stringify(dto) }),
  deleteRateZone: (id: string) => req(`/api/rates/zones/${id}`, { method: 'DELETE' }),
  rateCharges: (): Promise<any[]> => req('/api/rates/charges'),
  saveRateCharge: (dto: any) => req('/api/rates/charges', { method: 'POST', body: JSON.stringify(dto) }),
  deleteRateCharge: (id: string) => req(`/api/rates/charges/${id}`, { method: 'DELETE' }),
  rateConfig: (yearId?: string): Promise<any[]> => req(`/api/rates/config${yearId ? `?yearId=${yearId}` : ''}`),
  saveRateConfig: (dto: any) => req('/api/rates/config', { method: 'POST', body: JSON.stringify(dto) }),
  deleteRateConfig: (id: string) => req(`/api/rates/config/${id}`, { method: 'DELETE' }),
  rateRebates: (): Promise<any[]> => req('/api/rates/rebates'),
  saveRateRebate: (dto: any) => req('/api/rates/rebates', { method: 'POST', body: JSON.stringify(dto) }),
  deleteRateRebate: (id: string) => req(`/api/rates/rebates/${id}`, { method: 'DELETE' }),
  instalmentPlans: (): Promise<any[]> => req('/api/rates/instalment-plans'),
  saveInstalmentPlan: (dto: any) => req('/api/rates/instalment-plans', { method: 'POST', body: JSON.stringify(dto) }),
  deleteInstalmentPlan: (id: string) => req(`/api/rates/instalment-plans/${id}`, { method: 'DELETE' }),
  glAccounts: (): Promise<any[]> => req('/api/rates/gl/accounts'),
  saveGlAccount: (dto: any) => req('/api/rates/gl/accounts', { method: 'POST', body: JSON.stringify(dto) }),
  deleteGlAccount: (id: string) => req(`/api/rates/gl/accounts/${id}`, { method: 'DELETE' }),
  glRules: (): Promise<any[]> => req('/api/rates/gl/rules'),
  saveGlRule: (dto: any) => req('/api/rates/gl/rules', { method: 'POST', body: JSON.stringify(dto) }),
  glPost: (financialYearId: string, preview = false): Promise<any> => req('/api/rates/gl/post', { method: 'POST', body: JSON.stringify({ financialYearId, preview }) }),
  glTrialBalance: (): Promise<any> => req('/api/rates/gl/trial-balance'),
  glReconciliation: (): Promise<any> => req('/api/rates/gl/reconciliation'),
  rateSettings: (): Promise<any> => req('/api/rates/settings'),
  saveRateSettings: (dto: any) => req('/api/rates/settings', { method: 'POST', body: JSON.stringify(dto) }),
  interestRun: (asAt?: string, preview = false): Promise<any> => req('/api/rates/interest-run', { method: 'POST', body: JSON.stringify({ asAt: asAt || undefined, preview }) }),
  assessments: (filters: Record<string, string> = {}, page = 1): Promise<{ columns: any[]; rows: any[]; total: number; page: number; totalPages: number }> => {
    const p = new URLSearchParams({ ...filters, page: String(page) });
    return req(`/api/rates/assessments?${p.toString()}`);
  },
  assessment: (id: string): Promise<any> => req(`/api/rates/assessments/${id}`),
  assessmentForProperty: (pid: string): Promise<{ id: string; created?: boolean }> => req(`/api/rates/assessments/by-property/${pid}`),
  // dangerous-dog register (companion animals)
  dangerousDogs: (propertyId: string): Promise<any[]> => req(`/api/animals/dogs?propertyId=${propertyId}`),
  dangerousDog: (id: string): Promise<any> => req(`/api/animals/dogs/${id}`),
  saveDangerousDog: (dto: any) => req('/api/animals/dogs', { method: 'POST', body: JSON.stringify(dto) }),
  deleteDangerousDog: (id: string) => req(`/api/animals/dogs/${id}/delete`, { method: 'POST', body: JSON.stringify({}) }),
  createAssessment: (dto: any) => req('/api/rates/assessments', { method: 'POST', body: JSON.stringify(dto) }),
  updateAssessment: (id: string, dto: any) => req(`/api/rates/assessments/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  raiseCharges: (id: string, financialYearId: string) => req(`/api/rates/assessments/${id}/raise`, { method: 'POST', body: JSON.stringify({ financialYearId }) }),
  // assessment ↔ properties (a holding can carry several properties)
  assessmentProperties: (id: string): Promise<Array<{ propertyId: string; address: string; titleDisplay: string; propertyNumber: string; isPrimary: boolean; landValue: number | null; owners: Array<{ customerId: string; name: string; number: string; isPrimary: boolean }> }>> => req(`/api/rates/assessments/${id}/properties`),
  assessmentValuationSum: (id: string): Promise<{ total: number; properties: number }> => req(`/api/rates/assessments/${id}/valuation-sum`),
  linkAssessmentProperty: (id: string, propertyId: string, makePrimary = false) => req(`/api/rates/assessments/${id}/properties`, { method: 'POST', body: JSON.stringify({ propertyId, makePrimary }) }),
  setAssessmentPrimaryProperty: (id: string, pid: string) => req(`/api/rates/assessments/${id}/properties/${pid}/primary`, { method: 'PATCH' }),
  unlinkAssessmentProperty: (id: string, pid: string) => req(`/api/rates/assessments/${id}/properties/${pid}`, { method: 'DELETE' }),
  rateAssessmentPropertySearch: (q: string): Promise<Array<{ id: string; propertyNumber: string; address: string }>> => req(`/api/rates/property-search?q=${encodeURIComponent(q)}`),
  rateCounts: (): Promise<{ assessments: number; arrears: number }> => req('/api/rates/counts'),
  /** Bounded: `count` and `totalOutstanding` are over the WHOLE arrears roll,
   *  `rows` is the page. `truncated` says the two differ. */
  rateArrears: (): Promise<{ rows: any[]; count: number; shown: number; truncated: boolean; totalOutstanding: number }> => req('/api/rates/arrears'),
  levyRun: (financialYearId: string) => req('/api/rates/levy-run', { method: 'POST', body: JSON.stringify({ financialYearId }) }),
  reverseLevy: (financialYearId: string) => req('/api/rates/reverse-levy', { method: 'POST', body: JSON.stringify({ financialYearId }) }),
  rateReports: (yearId: string): Promise<{ byCategory: any[]; byCharge: any[]; totalLevied: number; totalOutstanding: number }> => req(`/api/rates/reports?yearId=${yearId}`),
  assessmentLedger: (id: string): Promise<any[]> => req(`/api/rates/assessments/${id}/ledger`),
  postTransaction: (id: string, dto: any) => req(`/api/rates/assessments/${id}/transactions`, { method: 'POST', body: JSON.stringify(dto) }),
  classify: (assessmentIds: string[], ratingCategoryId: string) => req('/api/rates/classify', { method: 'POST', body: JSON.stringify({ assessmentIds, ratingCategoryId }) }),
  disputes: (status?: string): Promise<any[]> => req(`/api/rates/disputes${status ? `?status=${status}` : ''}`),
  saveDispute: (dto: any) => req('/api/rates/disputes', { method: 'POST', body: JSON.stringify(dto) }),
  raiseSupplementary: (dto: any) => req('/api/rates/supplementary', { method: 'POST', body: JSON.stringify(dto) }),
  paymentMethods: (): Promise<any> => req('/api/rates/payment-methods'),
  savePaymentMethods: (dto: any) => req('/api/rates/payment-methods', { method: 'POST', body: JSON.stringify(dto) }),
  arrangements: (opts: { status?: string; assessmentId?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); if (opts.status) p.set('status', opts.status); if (opts.assessmentId) p.set('assessmentId', opts.assessmentId);
    const qs = p.toString(); return req(`/api/rates/arrangements${qs ? `?${qs}` : ''}`);
  },
  saveArrangement: (dto: any) => req('/api/rates/arrangements', { method: 'POST', body: JSON.stringify(dto) }),
  arrangementStatus: (id: string, status: string) => req(`/api/rates/arrangements/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  arrangementPay: (id: string, amount?: number) => req(`/api/rates/arrangements/${id}/pay`, { method: 'POST', body: JSON.stringify({ amount }) }),
  reviewArrangementDefaults: () => req('/api/rates/arrangements/review-defaults', { method: 'POST', body: JSON.stringify({}) }),
  rateModel: (yearId: string, overrides: Record<string, number> = {}): Promise<{ rows: any[]; currentTotal: number; modelledTotal: number }> => req('/api/rates/modelling', { method: 'POST', body: JSON.stringify({ yearId, overrides }) }),
  section721: (years = 5): Promise<any[]> => req(`/api/rates/section721?years=${years}`),
  saleCases: (status?: string): Promise<any[]> => req(`/api/rates/sale-of-land${status ? `?status=${status}` : ''}`),
  /** How many sale cases the same filter really matches, and the arrears, recovery
   *  costs and trust surplus across all of them rather than across the visible 500.
   *  The money is the point here: the row cap rarely bites, but a surplus held on
   *  trust for a dispossessed former owner must not be a total of one page. */
  saleCasesCount: (status?: string): Promise<RegisterCount & { totalArrears: number; totalCleared: number; totalCosts: number; totalSurplus: number }> => req(`/api/rates/sale-of-land/count${status ? `?status=${status}` : ''}`),
  saleCase: (id: string): Promise<any> => req(`/api/rates/sale-of-land/${id}`),
  saleOpen: (assessmentId: string, dto: any = {}) => req('/api/rates/sale-of-land/open', { method: 'POST', body: JSON.stringify({ assessmentId, ...dto }) }),
  saleAdvance: (id: string, dto: any) => req(`/api/rates/sale-of-land/${id}/advance`, { method: 'POST', body: JSON.stringify(dto) }),
  saleComplete: (id: string, dto: any) => req(`/api/rates/sale-of-land/${id}/complete`, { method: 'POST', body: JSON.stringify(dto) }),
  saleWithdraw: (id: string, dto: any = {}) => req(`/api/rates/sale-of-land/${id}/withdraw`, { method: 'POST', body: JSON.stringify(dto) }),
  eofy: () => req('/api/rates/eofy', { method: 'POST' }),
  notices: (yearId?: string): Promise<any[]> => req(`/api/rates/notices${yearId ? `?yearId=${yearId}` : ''}`),
  /* How many notices the same year really holds. The register above returns the
     most recent 500 and the grid pages and filters THOSE in the browser, so a
     notice number read down the phone was not findable and nothing said so. */
  noticesCount: (yearId?: string): Promise<RegisterCount> => req(`/api/rates/notices/count${yearId ? `?yearId=${yearId}` : ''}`),
  /* The Landgate valuation roll, reviews and interim rating (M06 WP01.15, WP01.24, WP01.16, WP01.09). */
  noticePrintBatchUrl: (yearId: string, type: string, seq?: number, pdf = false) => withToken(`${API_BASE}/api/rates/notice-production/print?financialYearId=${encodeURIComponent(yearId)}&noticeType=${type}${seq != null ? `&instalmentSeq=${seq}` : ''}${pdf ? '&format=pdf' : ''}`),
  /* Local government elections (M06 WP01.31). */
  elections: () => req('/api/governance/elections'),
  saveElection: (b: any) => req('/api/governance/elections', { method: 'PUT', body: JSON.stringify(b) }),
  electorClaims: (status?: string) => req(`/api/governance/elections/claims${status ? `?status=${status}` : ''}`),
  receiveElectorClaim: (b: any) => req('/api/governance/elections/claims', { method: 'POST', body: JSON.stringify(b) }),
  decideElectorClaim: (id: string, b: any) => req(`/api/governance/elections/claims/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  electionRoll: (id: string) => req(`/api/governance/elections/${id}/roll`),
  electionRollCsvUrl: (id: string) => withToken(`${API_BASE}/api/governance/elections/${id}/roll.csv`),
  nominations: (id: string) => req(`/api/governance/elections/${id}/nominations`),
  nominationsSummary: (id: string) => req(`/api/governance/elections/${id}/nominations/summary`),
  receiveNomination: (b: any) => req('/api/governance/elections/nominations', { method: 'POST', body: JSON.stringify(b) }),
  decideNomination: (id: string, b: any) => req(`/api/governance/elections/nominations/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  /* Debt recovery letters (M06 WP01.30). */
  recoveryLetterTemplates: () => req('/api/rates/recovery-letters/templates'),
  saveRecoveryLetterTemplate: (b: any) => req('/api/rates/recovery-letters/templates', { method: 'PUT', body: JSON.stringify(b) }),
  recoveryRunLettersUrl: (runId: string, pdf = false) => withToken(`${API_BASE}/api/rates/recovery-letters/runs/${runId}/print${pdf ? '?format=pdf' : ''}`),
  /* Small balance write-offs and prepaid rates (M06 WP01.29). */
  smallBalanceBatches: () => req('/api/rates/small-balances'),
  smallBalanceLines: (id: string) => req(`/api/rates/small-balances/${id}/lines`),
  proposeSmallBalances: (b: any) => req('/api/rates/small-balances', { method: 'POST', body: JSON.stringify(b) }),
  approveSmallBalances: (id: string) => req(`/api/rates/small-balances/${id}/approve`, { method: 'POST', body: '{}' }),
  declineSmallBalances: (id: string, b: any) => req(`/api/rates/small-balances/${id}/decline`, { method: 'POST', body: JSON.stringify(b) }),
  prepaidRates: () => req('/api/rates/small-balances/prepaid'),
  postPrepaidRates: () => req('/api/rates/small-balances/prepaid', { method: 'POST', body: '{}' }),
  /* Rates reports as at any date (M06 WP01.14, WP01.21, WP01.26). */
  ratesReportCatalogue: () => req('/api/rates/report-library'),
  ratesReport: (key: string, asAt: string) => req(`/api/rates/report-library/${encodeURIComponent(key)}?asAt=${encodeURIComponent(asAt)}`),
  ratesRevenueBudget: (yearId: string) => req(`/api/rates/report-library/budget?yearId=${encodeURIComponent(yearId)}`),
  saveRatesRevenueBudget: (b: any) => req('/api/rates/report-library/budget', { method: 'PUT', body: JSON.stringify(b) }),
  /* One-off land charges (M06 WP01.13). */
  landChargeTypes: () => req('/api/rates/land-charges/types'),
  saveLandChargeType: (b: any) => req('/api/rates/land-charges/types', { method: 'PUT', body: JSON.stringify(b) }),
  landCharges: (q: { assessmentId?: string; typeId?: string } = {}) => req(`/api/rates/land-charges?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as any).toString()}`),
  raiseLandCharge: (b: any) => req('/api/rates/land-charges', { method: 'POST', body: JSON.stringify(b) }),
  reverseLandCharge: (id: string, b: any) => req(`/api/rates/land-charges/${id}/reverse`, { method: 'POST', body: JSON.stringify(b) }),
  /* Rates refunds through accounts payable (M06 WP01.12). */
  refundRequests: (status?: string) => req(`/api/rates/refund-requests${status ? `?status=${status}` : ''}`),
  refundRequest: (id: string) => req(`/api/rates/refund-requests/${id}`),
  raiseRefundRequest: (b: any) => req('/api/rates/refund-requests', { method: 'POST', body: JSON.stringify(b) }),
  verifyRefundRequest: (id: string, b: any) => req(`/api/rates/refund-requests/${id}/verify`, { method: 'POST', body: JSON.stringify(b) }),
  approveRefundRequest: (id: string) => req(`/api/rates/refund-requests/${id}/approve`, { method: 'POST', body: '{}' }),
  declineRefundRequest: (id: string, b: any) => req(`/api/rates/refund-requests/${id}/decline`, { method: 'POST', body: JSON.stringify(b) }),
  valuationImports: () => req('/api/rates/valuations/imports'),
  stageValuationRoll: (b: any) => req('/api/rates/valuations/imports', { method: 'POST', body: JSON.stringify(b) }),
  valuationRollReport: (id: string, status?: string) => req(`/api/rates/valuations/imports/${id}${status ? `?status=${status}` : ''}`),
  applyValuationRoll: (id: string, b: any) => req(`/api/rates/valuations/imports/${id}/apply`, { method: 'POST', body: JSON.stringify(b) }),
  discardValuationRoll: (id: string) => req(`/api/rates/valuations/imports/${id}/discard`, { method: 'POST', body: '{}' }),
  valuationReviews: () => req('/api/rates/valuations/reviews'),
  valuationReview: (assessmentId: string, b: any) => req(`/api/rates/valuations/reviews/${assessmentId}`, { method: 'POST', body: JSON.stringify(b) }),
  interimRate: (assessmentId: string, b: any) => req(`/api/rates/assessments/${assessmentId}/interim`, { method: 'POST', body: JSON.stringify(b) }),
  raiseInstalmentCharges: () => req('/api/rates/instalment-charges', { method: 'POST', body: '{}' }),
  /* The WA Emergency Services Levy (M06 WP01.07, WP01.19, WP01.25). */
  eslCategories: (yearId?: string) => req(`/api/rates/esl/categories${yearId ? `?yearId=${yearId}` : ''}`),
  saveEslCategory: (b: any) => req('/api/rates/esl/categories', { method: 'PUT', body: JSON.stringify(b) }),
  assignEsl: (items: any[]) => req('/api/rates/esl/assign', { method: 'POST', body: JSON.stringify({ items }) }),
  eslLevyReport: (yearId?: string) => req(`/api/rates/esl/levy-report${yearId ? `?yearId=${yearId}` : ''}`),
  eslRemittances: (yearId?: string) => req(`/api/rates/esl/remittances${yearId ? `?yearId=${yearId}` : ''}`),
  remitEsl: (b: any) => req('/api/rates/esl/remittances', { method: 'POST', body: JSON.stringify(b) }),
  /* Rating scenarios (M06 WP01.05, WP01.06). */
  scenarios: () => req('/api/rates/scenarios'),
  newScenario: (b: any) => req('/api/rates/scenarios', { method: 'POST', body: JSON.stringify(b) }),
  scenario: (id: string) => req(`/api/rates/scenarios/${id}`),
  saveScenario: (id: string, b: any) => req(`/api/rates/scenarios/${id}`, { method: 'PATCH', body: JSON.stringify(b) }),
  scenarioResults: (id: string) => req(`/api/rates/scenarios/${id}/results`),
  scenarioSensitivity: (id: string, variable: string) => req(`/api/rates/scenarios/${id}/sensitivity?variable=${variable}`),
  scenarioProjection: (id: string) => req(`/api/rates/scenarios/${id}/projection`),
  compareScenarios: (ids: string[]) => req(`/api/rates/scenarios/compare?ids=${ids.join(',')}`),
  applyScenario: (id: string) => req(`/api/rates/scenarios/${id}/apply`, { method: 'POST', body: '{}' }),
  archiveScenario: (id: string) => req(`/api/rates/scenarios/${id}/archive`, { method: 'POST', body: '{}' }),
  /* WA rebates and the claim to the State (M06 WP01.03, WP01.04). */
  waConcessions: (yearId?: string) => req(`/api/rates/wa-rebates/concessions${yearId ? `?yearId=${yearId}` : ''}`),
  saveWaConcession: (assessmentId: string, b: any) => req(`/api/rates/wa-rebates/concessions/${assessmentId}`, { method: 'PUT', body: JSON.stringify(b) }),
  waClaims: (yearId?: string) => req(`/api/rates/wa-rebates/claims${yearId ? `?yearId=${yearId}` : ''}`),
  newWaClaim: (b: any) => req('/api/rates/wa-rebates/claims', { method: 'POST', body: JSON.stringify(b) }),
  lodgeWaClaim: (id: string) => req(`/api/rates/wa-rebates/claims/${id}/lodge`, { method: 'POST', body: '{}' }),
  waClaimFile: (id: string) => req(`/api/rates/wa-rebates/claims/${id}/file`),
  waClaimResponse: (id: string, content: string) => req(`/api/rates/wa-rebates/claims/${id}/response`, { method: 'POST', body: JSON.stringify({ content }) }),
  waDefermentReport: (yearId?: string) => req(`/api/rates/wa-rebates/deferments/report${yearId ? `?yearId=${yearId}` : ''}`),
  waDeferment: (assessmentId: string) => req(`/api/rates/wa-rebates/deferments/${assessmentId}`),
  waDefer: (assessmentId: string, b: any) => req(`/api/rates/wa-rebates/deferments/${assessmentId}/defer`, { method: 'POST', body: JSON.stringify(b) }),
  waReinstate: (assessmentId: string, b: any) => req(`/api/rates/wa-rebates/deferments/${assessmentId}/reinstate`, { method: 'POST', body: JSON.stringify(b) }),
  correctWaLine: (id: string, b: any) => req(`/api/rates/wa-rebates/lines/${id}/correct`, { method: 'POST', body: JSON.stringify(b) }),
  /* Debt recovery on a schedule (M06 WP01.02). */
  recoveryRules: () => req('/api/rates/recovery-schedule/rules'),
  saveRecoveryRules: (b: any) => req('/api/rates/recovery-schedule/rules', { method: 'PUT', body: JSON.stringify(b) }),
  recoveryDue: (asAt?: string) => req(`/api/rates/recovery-schedule/due${asAt ? `?asAt=${encodeURIComponent(asAt)}` : ''}`),
  runRecoverySchedule: (asAt?: string) => req('/api/rates/recovery-schedule/run', { method: 'POST', body: JSON.stringify({ asAt }) }),
  recoveryRuns: () => req('/api/rates/recovery-schedule/runs'),
  /* Notices through the notice production supplier (M06 WP01.01, WP01.27). */
  noticeExtract: (dto: any) => req('/api/rates/notice-production/extract', { method: 'POST', body: JSON.stringify(dto) }),
  noticeExtractRuns: () => req('/api/rates/notice-production/runs'),
  noticeReturnStatus: (fileName: string, content: string) => req('/api/rates/notice-production/status', { method: 'POST', body: JSON.stringify({ fileName, content }) }),
  noticeReturnDocument: (fileName: string, dataBase64: string) => req('/api/rates/notice-production/documents', { method: 'POST', body: JSON.stringify({ fileName, dataBase64 }) }),
  noticeReturnRuns: () => req('/api/rates/notice-production/returns'),
  setNoticeDelivery: (customerId: string, byEmail: boolean) => req(`/api/rates/notice-production/customers/${customerId}/delivery`, { method: 'POST', body: JSON.stringify({ byEmail }) }),
  generateNotices: (financialYearId: string, noticeType = 'annual', instalmentSeq?: number) => req('/api/rates/notices/generate', { method: 'POST', body: JSON.stringify({ financialYearId, noticeType, instalmentSeq }) }),
  noticePrintUrl: (id: string) => withToken(`${API_BASE}/api/rates/notices/${id}/print`),
  noticeForAssessment: (id: string, noticeType = 'annual', instalmentSeq?: number): Promise<{ id: string; created?: boolean }> => req(`/api/rates/assessments/${id}/notice`, { method: 'POST', body: JSON.stringify({ noticeType, instalmentSeq }) }),
  apportionment: (id: string, settlementDate: string): Promise<any> => req(`/api/rates/assessments/${id}/apportionment?settlementDate=${encodeURIComponent(settlementDate)}`),
  settlementStatementUrl: (id: string, settlementDate: string, opts: { layout?: string; reference?: string; pdf?: boolean } = {}) => withToken(`${API_BASE}/api/rates/settlement/assessments/${id}/print?settlementDate=${encodeURIComponent(settlementDate)}${opts.layout ? `&layout=${opts.layout}` : ''}${opts.reference ? `&reference=${encodeURIComponent(opts.reference)}` : ''}${opts.pdf ? '&format=pdf' : ''}`),
  settlementWording: (layout?: string) => req(`/api/rates/settlement/wording${layout ? `?layout=${layout}` : ''}`),
  saveSettlementWording: (b: any) => req('/api/rates/settlement/wording', { method: 'PUT', body: JSON.stringify(b) }),
  apportionmentPrintUrl: (id: string, settlementDate: string) => withToken(`${API_BASE}/api/rates/assessments/${id}/apportionment/print?settlementDate=${encodeURIComponent(settlementDate)}`),
  instalmentPosition: (id: string, yearId?: string): Promise<{ yearId: string | null; yearCode: string | null; instalments: any[]; numberOfInstalments: number; levy: number; paid: number; outstanding: number; credit: number }> => req(`/api/rates/assessments/${id}/instalments${yearId ? `?yearId=${yearId}` : ''}`),
  importPayments: (rows: any[]) => req('/api/rates/import/payments', { method: 'POST', body: JSON.stringify({ rows }) }),
  importValuations: (rows: any[]) => req('/api/rates/import/valuations', { method: 'POST', body: JSON.stringify({ rows }) }),
  s603: (id: string): Promise<any> => req(`/api/rates/assessments/${id}/s603`),
  // Receipting
  receipts: (opts: { assessmentId?: string; from?: string; to?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); if (opts.assessmentId) p.set('assessmentId', opts.assessmentId); if (opts.from) p.set('from', opts.from); if (opts.to) p.set('to', opts.to);
    const qs = p.toString(); return req(`/api/rates/receipts${qs ? `?${qs}` : ''}`);
  },
  /** How many receipts the same date range really covers. 500 on a council that
   *  banks tens of thousands a year is about a fortnight. */
  receiptsCount: (opts: { assessmentId?: string; from?: string; to?: string } = {}): Promise<RegisterCount> => {
    const p = new URLSearchParams(); if (opts.assessmentId) p.set('assessmentId', opts.assessmentId); if (opts.from) p.set('from', opts.from); if (opts.to) p.set('to', opts.to);
    const qs = p.toString(); return req(`/api/rates/receipts/count${qs ? `?${qs}` : ''}`);
  },
  createReceipt: (dto: any) => req('/api/rates/receipts', { method: 'POST', body: JSON.stringify(dto) }),
  reverseReceipt: (id: string) => req(`/api/rates/receipts/${id}/reverse`, { method: 'POST', body: JSON.stringify({}) }),
  receiptPrintUrl: (id: string) => withToken(`${API_BASE}/api/rates/receipts/${id}/print`),
  // Direct debit run + ABA file
  ddRuns: (): Promise<any[]> => req('/api/rates/dd-runs'),
  ddRun: (asAt?: string, preview = false): Promise<any> => req('/api/rates/dd-run', { method: 'POST', body: JSON.stringify({ asAt: asAt || undefined, preview }) }),
  ddAbaUrl: (opts: { asAt?: string; runId?: string } = {}) => {
    const p = new URLSearchParams(); if (opts.asAt) p.set('asAt', opts.asAt); if (opts.runId) p.set('runId', opts.runId);
    const qs = p.toString(); return withToken(`${API_BASE}/api/rates/dd-run/aba${qs ? `?${qs}` : ''}`);
  },
  // Pensioner subsidy claim
  subsidyClaim: (yearId: string): Promise<any> => req(`/api/rates/subsidy-claim?yearId=${yearId}`),
  // Debt recovery
  recovery: (minBalance?: number): Promise<any[]> => req(`/api/rates/recovery${minBalance != null ? `?minBalance=${minBalance}` : ''}`),
  /** How many assessments are really in recovery and what they owe between them.
   *  The register is ordered by arrears outstanding, so its cap always falls on
   *  the smallest debts and the screen looks complete when it is not. */
  recoveryCount: (minBalance?: number): Promise<RegisterCount & { totalOutstanding: number }> =>
    req(`/api/rates/recovery/count${minBalance != null ? `?minBalance=${minBalance}` : ''}`),
  recoveryActions: (assessmentId: string): Promise<any[]> => req(`/api/rates/recovery/${assessmentId}/actions`),
  recordRecoveryAction: (dto: any) => req('/api/rates/recovery/action', { method: 'POST', body: JSON.stringify(dto) }),
  runRecoveryStage: (dto: any) => req('/api/rates/recovery/run-stage', { method: 'POST', body: JSON.stringify(dto) }),
  // Exemptions / non-rateable land
  exemptions: (): Promise<any[]> => req('/api/rates/exemptions'),
  setExemption: (id: string, dto: any) => req(`/api/rates/assessments/${id}/exemption`, { method: 'POST', body: JSON.stringify(dto) }),
  // Postponed / deferred rates
  postponements: (): Promise<any[]> => req('/api/rates/postponements'),
  setPostponement: (id: string, dto: any) => req(`/api/rates/assessments/${id}/postponement`, { method: 'POST', body: JSON.stringify(dto) }),
  writeOffPostponements: (years = 5) => req('/api/rates/postponements/write-off', { method: 'POST', body: JSON.stringify({ years }) }),
  // Refunds & credit management
  credits: (): Promise<any[]> => req('/api/rates/credits'),
  refundCredit: (id: string, dto: any) => req(`/api/rates/assessments/${id}/refund`, { method: 'POST', body: JSON.stringify(dto) }),
  transferCredit: (dto: any) => req('/api/rates/credit-transfer', { method: 'POST', body: JSON.stringify(dto) }),
  // Hardship
  // generic document attachments (against any record via entityCode + recordId)
  recordAttachments: (entityCode: string, recordId: string): Promise<any[]> => req(`/api/attachments?entityCode=${encodeURIComponent(entityCode)}&recordId=${recordId}`),
  attachmentUpload: (dto: { entityCode: string; recordId: string; fileName: string; contentType: string; dataBase64: string; docType?: string }): Promise<{ id: string }> => req('/api/attachments', { method: 'POST', body: JSON.stringify(dto) }),
  attachmentRemove: (id: string) => req(`/api/attachments/${id}`, { method: 'DELETE' }),
  attachmentDownloadUrl: (id: string) => withToken(`${API_BASE}/api/attachments/${id}/download`),
  /** WHETHER THE FILES ON A RECORD ARE PUBLISHED, ASKED OF THE SERVER.
   *
   *  Only a report to council has an answer (`known`), and the answer is the one
   *  property.gov_report_attachments_are_public gives — the same function the
   *  councillor's pack, the councillor's download and the public business paper
   *  ask. The sentences come back with it on purpose: a screen that wrote its own
   *  would be a second account of a rule it does not apply, free to drift from
   *  the one that actually decides what gets printed where. */
  attachmentDisclosure: (entityCode: string, recordId: string): Promise<AttachmentDisclosure> =>
    req(`/api/attachments/disclosure?entityCode=${encodeURIComponent(entityCode)}&recordId=${recordId}`),
  hardship: (status?: string): Promise<any[]> => req(`/api/rates/hardship${status ? `?status=${status}` : ''}`),
  hardshipGet: (id: string): Promise<any> => req(`/api/rates/hardship/${id}`),
  saveHardship: (dto: any) => req('/api/rates/hardship', { method: 'POST', body: JSON.stringify(dto) }),
  cloneHardship: (id: string): Promise<any> => req(`/api/rates/hardship/${id}/clone`, { method: 'POST', body: JSON.stringify({}) }),
  decideHardship: (id: string, dto: any) => req(`/api/rates/hardship/${id}/decision`, { method: 'PATCH', body: JSON.stringify(dto) }),
  // Statutory rating statement
  ratingStatement: (yearId: string): Promise<any> => req(`/api/rates/rating-statement?yearId=${yearId}`),
  // Subdivision / consolidation reconciliation
  reconcile: (): Promise<any> => req('/api/rates/reconcile'),
  reconcileApply: (dto: any) => req('/api/rates/reconcile/apply', { method: 'POST', body: JSON.stringify(dto) }),

  // ---- Finance — General Ledger ----------------------------------------------
  finSummary: (): Promise<any> => req('/api/finance/summary'),
  /* Build 61: the Overview tab on Home, only what this officer may see. */
  homeOverview: (): Promise<any> => req('/api/overview'),
  finAccounts: (): Promise<any[]> => req('/api/finance/accounts'),
  finSaveAccount: (dto: any) => req('/api/finance/accounts', { method: 'POST', body: JSON.stringify(dto) }),
  finDeleteAccount: (id: string) => req(`/api/finance/accounts/${id}`, { method: 'DELETE' }),
  finAccountTx: (id: string, from?: string, to?: string): Promise<any> => req(`/api/finance/accounts/${id}/transactions${from || to ? `?${from ? `from=${from}&` : ''}${to ? `to=${to}` : ''}` : ''}`),
  finPeriods: (yearId?: string): Promise<any[]> => req(`/api/finance/periods${yearId ? `?yearId=${yearId}` : ''}`),
  finSetPeriodStatus: (id: string, status: string) => req(`/api/finance/periods/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  finJournals: (yearId?: string, source?: string): Promise<any[]> => req(`/api/finance/journals${yearId || source ? `?${yearId ? `yearId=${yearId}&` : ''}${source ? `source=${source}` : ''}` : ''}`),
  finJournal: (id: string): Promise<any> => req(`/api/finance/journals/${id}`),
  finCreateJournal: (dto: any) => req('/api/finance/journals', { method: 'POST', body: JSON.stringify(dto) }),
  finReverseJournal: (id: string) => req(`/api/finance/journals/${id}/reverse`, { method: 'POST' }),
  finWithdrawJournal: (id: string, reason: string) => req(`/api/finance/journals/${id}/withdraw`, { method: 'POST', body: JSON.stringify({ reason }) }),
  finControls: (): Promise<{ journalApproval: 'off' | 'all' | 'over'; journalApprovalOver: number | null; myAccountRanges: string[] | null }> => req('/api/finance/controls'),
  finSaveControls: (dto: { journalApproval: string; journalApprovalOver?: number | null }) => req('/api/finance/controls', { method: 'PATCH', body: JSON.stringify(dto) }),
  finTrialBalance: (fund?: string): Promise<any> => req(`/api/finance/trial-balance${fund ? `?fund=${fund}` : ''}`),
  finFunds: (): Promise<any> => req('/api/finance/funds'),
  finInterfund: (): Promise<any> => req('/api/finance/interfund'),
  finSaveInterfund: (b: any): Promise<any> => req('/api/finance/interfund', { method: 'POST', body: JSON.stringify(b) }),
  // Grants register
  grants: (status?: string): Promise<any[]> => req(`/api/grants${status ? `?status=${status}` : ''}`),
  grant: (id: string): Promise<any> => req(`/api/grants/${id}`),
  grantsDashboard: (): Promise<any> => req('/api/grants/dashboard'),
  saveGrant: (dto: any) => req('/api/grants', { method: 'POST', body: JSON.stringify(dto) }),
  grantReceive: (id: string, dto: any) => req(`/api/grants/${id}/receive`, { method: 'POST', body: JSON.stringify(dto) }),
  grantExpenditure: (id: string, dto: any) => req(`/api/grants/${id}/expenditure`, { method: 'POST', body: JSON.stringify(dto) }),
  /* M07 WP02.01, .02, .03, .08, .13, .19, .20 */
  /* M08: receivables, cashiering and banking */
  arSettings: () => req('/api/ar/settings'),
  saveArSettings: (b: any) => req('/api/ar/settings', { method: 'PATCH', body: JSON.stringify(b) }),
  arRoute: (amount: number) => req(`/api/ar/route?amount=${amount}`),
  arReceiptAllocations: (id: string) => req(`/api/ar/receipts/${id}/allocations`),
  arApplyReceipt: (id: string, allocations: any[]) => req(`/api/ar/receipts/${id}/apply`, { method: 'POST', body: JSON.stringify({ allocations }) }),
  arReverseAllocation: (id: string, reason: string) => req(`/api/ar/allocations/${id}/reverse`, { method: 'POST', body: JSON.stringify({ reason }) }),
  arTrialBalance: (from: string, to: string) => req(`/api/ar/reports/trial-balance?from=${from}&to=${to}`),
  arBalancesByType: (asAt: string) => req(`/api/ar/reports/balances-by-type?asAt=${asAt}`),
  arWriteOffsReport: (from: string, to: string) => req(`/api/ar/reports/write-offs?from=${from}&to=${to}`),
  arInvoiceGroups: () => req('/api/ar/invoice-groups'),
  saveArInvoiceGroup: (b: any) => req('/api/ar/invoice-groups', { method: 'PUT', body: JSON.stringify(b) }),
  arInvoiceTemplates: () => req('/api/ar/invoice-templates'),
  saveArInvoiceTemplate: (b: any) => req('/api/ar/invoice-templates', { method: 'PUT', body: JSON.stringify(b) }),
  cashierSession: () => req('/api/cashier/session'),
  cashierClose: (b: any) => req('/api/cashier/close', { method: 'POST', body: JSON.stringify(b) }),
  cashierSessions: (date: string) => req(`/api/cashier/sessions?date=${date}`),
  cashierEndOfDay: (date: string, locationId?: string) => req(`/api/cashier/end-of-day?date=${date}${locationId ? `&locationId=${locationId}` : ''}`),
  cashierLocations: () => req('/api/cashier/locations'),
  saveCashierLocation: (b: any) => req('/api/cashier/locations', { method: 'PUT', body: JSON.stringify(b) }),
  cashierAssign: (b: any) => req('/api/cashier/assignments', { method: 'PUT', body: JSON.stringify(b) }),
  cashierSplit: (b: any) => req('/api/cashier/split', { method: 'POST', body: JSON.stringify(b) }),
  /* Ticketing (BR-T0 to BR-T9). */
  tkSettings: (): Promise<any> => req('/api/ticketing/settings'),
  tkSaveSettings: (dto: any): Promise<any> => req('/api/ticketing/settings', { method: 'POST', body: JSON.stringify(dto) }),
  tkPolicies: (): Promise<any[]> => req('/api/ticketing/policies'),
  tkSavePolicy: (dto: any): Promise<any> => req('/api/ticketing/policies', { method: 'POST', body: JSON.stringify(dto) }),
  tkSeatMaps: (): Promise<any[]> => req('/api/ticketing/seat-maps'),
  tkSaveSeatMap: (dto: any): Promise<any> => req('/api/ticketing/seat-maps', { method: 'POST', body: JSON.stringify(dto) }),
  tkEvents: (): Promise<any[]> => req('/api/ticketing/events'),
  tkEvent: (id: string): Promise<any> => req(`/api/ticketing/events/${id}`),
  tkSaveEvent: (dto: any): Promise<any> => req('/api/ticketing/events', { method: 'POST', body: JSON.stringify(dto) }),
  tkSetStatus: (id: string, status: string): Promise<any> => req(`/api/ticketing/events/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  tkAttendees: (id: string): Promise<any[]> => req(`/api/ticketing/events/${id}/attendees`),
  tkReport: (id: string): Promise<any> => req(`/api/ticketing/events/${id}/report`),
  tkOrders: (q: any = {}): Promise<any[]> => req(`/api/ticketing/orders?${new URLSearchParams(q).toString()}`),
  tkOrder: (id: string): Promise<any> => req(`/api/ticketing/orders/${id}`),
  tkCreateOrder: (dto: any): Promise<any> => req('/api/ticketing/orders', { method: 'POST', body: JSON.stringify(dto) }),
  tkPay: (id: string, dto: any): Promise<any> => req(`/api/ticketing/orders/${id}/pay`, { method: 'POST', body: JSON.stringify(dto) }),
  tkCancel: (id: string): Promise<any> => req(`/api/ticketing/orders/${id}/cancel`, { method: 'POST', body: JSON.stringify({}) }),
  tkRefundQuote: (ticketIds: string[]): Promise<any> => req('/api/ticketing/refund-quote', { method: 'POST', body: JSON.stringify({ ticketIds }) }),
  tkRefund: (dto: any): Promise<any> => req('/api/ticketing/refunds', { method: 'POST', body: JSON.stringify(dto) }),
  tkCreditsHeld: (): Promise<any> => req('/api/ticketing/credits/outstanding'),
  tkCheckIn: (dto: any): Promise<any> => req('/api/ticketing/check-in', { method: 'POST', body: JSON.stringify(dto) }),
  tkPrint: (dto: any): Promise<string> => fetchText('/api/ticketing/print', { method: 'POST', body: JSON.stringify(dto) }),
  tkApple: (id: string): Promise<any> => req(`/api/ticketing/tickets/${id}/apple-wallet`),
  tkGoogle: (id: string): Promise<any> => req(`/api/ticketing/tickets/${id}/google-wallet`),
  tkSeasons: (): Promise<any[]> => req('/api/ticketing/seasons'),
  tkSaveSeason: (dto: any): Promise<any> => req('/api/ticketing/seasons', { method: 'POST', body: JSON.stringify(dto) }),
  tkExternal: (): Promise<any[]> => req('/api/ticketing/external'),
  tkExternalSync: (): Promise<any> => req('/api/ticketing/external/sync', { method: 'POST', body: JSON.stringify({}) }),
  /* EFTPOS through Linkly (BR-23). */
  eftposSettings: (): Promise<any> => req('/api/eftpos/settings'),
  eftposSaveSettings: (dto: any): Promise<any> => req('/api/eftpos/settings', { method: 'POST', body: JSON.stringify(dto) }),
  eftposPair: (dto: any): Promise<any> => req('/api/eftpos/terminals/pair', { method: 'POST', body: JSON.stringify(dto) }),
  eftposPurchase: (dto: any): Promise<any> => req('/api/eftpos/transactions', { method: 'POST', body: JSON.stringify(dto) }),
  eftposStatus: (id: string): Promise<any> => req(`/api/eftpos/transactions/${id}`),
  eftposCancel: (id: string): Promise<any> => req(`/api/eftpos/transactions/${id}/cancel`, { method: 'POST', body: JSON.stringify({}) }),
  eftposTransactions: (): Promise<any[]> => req('/api/eftpos/transactions'),
  /* Asset Vision by API (WP10.24, WP10.25). */
  avApiSettings: (): Promise<any> => req('/api/assets/asset-vision/api'),
  avApiSave: (dto: any): Promise<any> => req('/api/assets/asset-vision/api', { method: 'POST', body: JSON.stringify(dto) }),
  avApiSync: (): Promise<any> => req('/api/assets/asset-vision/api/sync', { method: 'POST', body: JSON.stringify({}) }),
  ddPlans: () => req('/api/ar/direct-debit/plans'),
  ddCalculate: (debtorId: string, q: Record<string, string>) => req(`/api/ar/direct-debit/debtors/${debtorId}/calculate?${new URLSearchParams(q).toString()}`),
  ddCreatePlan: (debtorId: string, b: any) => req(`/api/ar/direct-debit/debtors/${debtorId}/plan`, { method: 'POST', body: JSON.stringify(b) }),
  arDdRuns: () => req('/api/ar/direct-debit/runs'),
  arDdRun: (b: any) => req('/api/ar/direct-debit/runs', { method: 'POST', body: JSON.stringify(b) }),
  ddRunAbaUrl: (id: string) => withToken(`${API_BASE}/api/ar/direct-debit/runs/${id}/aba`),
  bankRules: () => req('/api/finance/bank-rules'),
  saveBankRule: (b: any) => req('/api/finance/bank-rules', { method: 'PUT', body: JSON.stringify(b) }),
  bankStatementPreview: (id: string, b: any) => req(`/api/finance/bank-rec/${id}/statement-preview`, { method: 'POST', body: JSON.stringify(b) }),
  bankStatementUpload: (id: string, b: any) => req(`/api/finance/bank-rec/${id}/statement-upload`, { method: 'POST', body: JSON.stringify(b) }),
  bankStatementFiles: (id: string) => req(`/api/finance/bank-rec/${id}/statement-files`),
  bankApplyRules: (id: string) => req(`/api/finance/bank-rec/${id}/apply-rules`, { method: 'POST' }),
  venueDebtorRules: () => req('/api/venue/debtor-rules/settings'),
  saveVenueDebtorRules: (b: any) => req('/api/venue/debtor-rules/settings', { method: 'PUT', body: JSON.stringify(b) }),
  venueDebtorHirers: () => req('/api/venue/debtor-rules/hirers'),
  venueDebtorOverride: (b: any) => req('/api/venue/debtor-rules/overrides', { method: 'POST', body: JSON.stringify(b) }),
  venueDebtorRevoke: (id: string) => req(`/api/venue/debtor-rules/overrides/${id}/revoke`, { method: 'POST' }),
  venueDebtorRuns: () => req('/api/venue/debtor-rules/runs'),
  venueDebtorRunItems: (id: string) => req(`/api/venue/debtor-rules/runs/${id}`),
  venueDebtorRun: (asAt?: string) => req('/api/venue/debtor-rules/run', { method: 'POST', body: JSON.stringify({ asAt }) }),
  grantFunders: () => req('/api/grants/funders'),
  saveGrantFunder: (b: any) => req('/api/grants/funders', { method: 'PUT', body: JSON.stringify(b) }),
  grantStatus: (id: string, status: string) => req(`/api/grants/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  grantClaim: (id: string, b: any) => req(`/api/grants/${id}/claims`, { method: 'POST', body: JSON.stringify(b) }),
  grantClaims: (id: string) => req(`/api/grants/${id}/claims`),
  grantPay: (id: string, b: any) => req(`/api/grants/${id}/pay`, { method: 'POST', body: JSON.stringify(b) }),
  grantAcquittal: (id: string) => req(`/api/grants/${id}/acquittal`),
  grantProgramReport: (format: string, asAt?: string) => req(`/api/grants/reports/program/${format}${asAt ? `?asAt=${asAt}` : ''}`),
  grantRoadExpenditure: (asAt?: string) => req(`/api/grants/reports/road-expenditure${asAt ? `?asAt=${asAt}` : ''}`),
  grantsCommission: (asAt?: string) => req(`/api/grants/reports/grants-commission${asAt ? `?asAt=${asAt}` : ''}`),
  grantRegisterReport: (by: string) => req(`/api/grants/reports/register?by=${by}`),
  grantBudgetCommitments: (year?: string) => req(`/api/grants/reports/budget-commitments${year ? `?year=${encodeURIComponent(year)}` : ''}`),
  grantReportXlsxUrl: (kind: string, asAt?: string) => withToken(`${API_BASE}/api/grants/reports/${kind}/xlsx${asAt ? `?asAt=${asAt}` : ''}`),
  /* Reserves (M07 WP02.17, WP02.18) */
  reserveTransferBetween: (b: any) => req('/api/reserves/transfer-between', { method: 'POST', body: JSON.stringify(b) }),
  reserveInterest: (id: string, b: any) => req(`/api/reserves/${id}/interest`, { method: 'POST', body: JSON.stringify(b) }),
  saveReserveBudget: (b: any) => req('/api/reserves/budget', { method: 'PUT', body: JSON.stringify(b) }),
  reserveStatement: (yearId?: string) => req(`/api/reserves/statement${yearId ? `?yearId=${yearId}` : ''}`),
  reserveStatementXlsxUrl: (yearId?: string) => withToken(`${API_BASE}/api/reserves/statement.xlsx${yearId ? `?yearId=${yearId}` : ''}`),
  // Restricted reserves register
  reserves: (yearId?: string): Promise<any[]> => req(`/api/reserves${yearId ? `?yearId=${yearId}` : ''}`),
  reservesReconciliation: (yearId?: string): Promise<any> => req(`/api/reserves/reconciliation${yearId ? `?yearId=${yearId}` : ''}`),
  /** Create or amend a restricted reserve. The route has always existed; there
   *  was no client for it and therefore no screen, so a council could see the
   *  reserves in its sample data and never add its own. */
  saveReserve: (dto: any) => req('/api/reserves', { method: 'POST', body: JSON.stringify(dto) }),
  reserveTransfer: (id: string, dto: any) => req(`/api/reserves/${id}/transfer`, { method: 'POST', body: JSON.stringify(dto) }),
  finQbrs: (yearId: string, quarter: number): Promise<any> => req(`/api/finance/qbrs?yearId=${yearId}&quarter=${quarter}`),
  finAdjustBudget: (dto: any) => req('/api/finance/budget/adjust', { method: 'POST', body: JSON.stringify(dto) }),
  finSaveBudgetReview: (dto: any) => req('/api/finance/budget/review', { method: 'POST', body: JSON.stringify(dto) }),
  finIncomeStatement: (yearId?: string): Promise<any> => req(`/api/finance/income-statement${yearId ? `?yearId=${yearId}` : ''}`),
  finBalanceSheet: (asAt?: string): Promise<any> => req(`/api/finance/balance-sheet${asAt ? `?asAt=${asAt}` : ''}`),
  finBudget: (yearId: string): Promise<any[]> => req(`/api/finance/budget?yearId=${yearId}`),
  finSetBudget: (dto: any) => req('/api/finance/budget', { method: 'POST', body: JSON.stringify(dto) }),
  finBudgetEntry: (yearId: string): Promise<any[]> => req(`/api/finance/budget/entry?yearId=${yearId}`),
  finSaveBudgets: (dto: { financialYearId: string; items: Array<{ accountId?: string; accountCode?: string; amount: number }> }) => req('/api/finance/budget/bulk', { method: 'POST', body: JSON.stringify(dto) }),
  finBudgetVariance: (yearId: string, amount = 0, pct = 0): Promise<any[]> => req(`/api/finance/budget/variance?yearId=${yearId}&amount=${amount}&pct=${pct}`),
  finIntegrity: (): Promise<{ healthy: boolean; checks: Array<{ key: string; label: string; ok: boolean; detail: string; rows?: any[] }> }> => req('/api/finance/integrity'),
  finCodeFormat: (): Promise<{ code: string; name: string; separator: string; segments: Array<{ name: string; width: number; kind: string }>; enforce: boolean; isActive: boolean }> => req('/api/finance/code-format'),
  finSaveCodeFormat: (dto: any): Promise<{ ok: boolean; example: string }> => req('/api/finance/code-format', { method: 'POST', body: JSON.stringify(dto) }),
  // ---- Cost allocation (full cost attribution) ----
  caDrivers: (): Promise<any[]> => req('/api/cost-allocation/drivers'),
  caSaveDriver: (dto: any) => req('/api/cost-allocation/drivers', { method: 'POST', body: JSON.stringify(dto) }),
  caDeleteDriver: (id: string) => req(`/api/cost-allocation/drivers/${id}`, { method: 'DELETE' }),
  caDriverValues: (id: string, yearId?: string): Promise<any[]> => req(`/api/cost-allocation/drivers/${id}/values${yearId ? `?yearId=${yearId}` : ''}`),
  caSaveDriverValues: (id: string, dto: { financialYearId?: string; items: Array<{ accountId: string; quantity: number }> }) => req(`/api/cost-allocation/drivers/${id}/values`, { method: 'POST', body: JSON.stringify(dto) }),
  caGroups: (yearId?: string): Promise<any[]> => req(`/api/cost-allocation/groups${yearId ? `?yearId=${yearId}` : ''}`),
  caSaveGroup: (dto: any): Promise<{ id: string }> => req('/api/cost-allocation/groups', { method: 'POST', body: JSON.stringify(dto) }),
  caDeleteGroup: (id: string) => req(`/api/cost-allocation/groups/${id}`, { method: 'DELETE' }),
  caPreview: (yearId?: string, groupId?: string): Promise<{ financialYearId: string; groups: any[]; totalToAllocate: number }> => {
    const p = new URLSearchParams(); if (yearId) p.set('yearId', yearId); if (groupId) p.set('groupId', groupId);
    const qs = p.toString(); return req(`/api/cost-allocation/preview${qs ? `?${qs}` : ''}`);
  },
  caRun: (dto: any): Promise<any> => req('/api/cost-allocation/run', { method: 'POST', body: JSON.stringify(dto) }),
  caRuns: (): Promise<any[]> => req('/api/cost-allocation/runs'),
  /** How many allocation runs the council has posted, against the 200 the register
   *  shows — sixteen years of monthly runs, and the one that falls off the end is
   *  the historical run somebody has gone looking for. */
  caRunsCount: (): Promise<RegisterCount> => req('/api/cost-allocation/runs/count'),
  caRunDetail: (id: string): Promise<any> => req(`/api/cost-allocation/runs/${id}`),
  caSummary: (yearId?: string): Promise<any> => req(`/api/cost-allocation/summary${yearId ? `?yearId=${yearId}` : ''}`),
  // procurement & purchasing
  procSettings: (): Promise<any> => req('/api/procurement/settings'),
  procSaveSettings: (dto: any) => req('/api/procurement/settings', { method: 'POST', body: JSON.stringify(dto) }),
  procCreditors: (): Promise<any[]> => req('/api/procurement/creditors'),
  procTenders: (status?: string): Promise<any[]> => req(`/api/procurement/tenders${status ? `?status=${status}` : ''}`),
  /** How many tenders the same filter really matches, the value awarded across all
   *  of them, and how many were flagged non-compliant with s55 - the number the
   *  500-row cap was quietly understating. */
  procTendersCount: (status?: string): Promise<RegisterCount & { totalAwarded: number; nonCompliant: number }> => req(`/api/procurement/tenders/count${status ? `?status=${status}` : ''}`),
  procTender: (id: string): Promise<any> => req(`/api/procurement/tenders/${id}`),
  procSaveTender: (dto: any) => req('/api/procurement/tenders', { method: 'POST', body: JSON.stringify(dto) }),
  procTenderStatus: (id: string, status: string) => req(`/api/procurement/tenders/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  procAddResponse: (id: string, dto: any) => req(`/api/procurement/tenders/${id}/responses`, { method: 'POST', body: JSON.stringify(dto) }),
  procRemoveResponse: (rid: string) => req(`/api/procurement/responses/${rid}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  procAwardTender: (id: string, dto: any) => req(`/api/procurement/tenders/${id}/award`, { method: 'POST', body: JSON.stringify(dto) }),
  procContracts: (q: { status?: string; publishable?: boolean } = {}): Promise<any[]> => { const p = new URLSearchParams(); if (q.status) p.set('status', q.status); if (q.publishable) p.set('publishable', 'true'); const s = p.toString(); return req(`/api/procurement/contracts${s ? `?${s}` : ''}`); },
  /** How many contracts the same filters really match, and their total value. With
   *  `publishable` this is the GIPA s.27E register, so the count is what says
   *  whether the published list is complete. */
  procContractsCount: (q: { status?: string; publishable?: boolean } = {}): Promise<RegisterCount & { totalValue: number }> => { const p = new URLSearchParams(); if (q.status) p.set('status', q.status); if (q.publishable) p.set('publishable', 'true'); const s = p.toString(); return req(`/api/procurement/contracts/count${s ? `?${s}` : ''}`); },
  procSaveContract: (dto: any) => req('/api/procurement/contracts', { method: 'POST', body: JSON.stringify(dto) }),
  procAccounts: (): Promise<any[]> => req('/api/procurement/accounts'),
  procCostCentres: (): Promise<any[]> => req('/api/procurement/cost-centres'),
  procDashboard: (): Promise<any> => req('/api/procurement/dashboard'),
  procBudget: (yearId?: string): Promise<any> => req(`/api/procurement/budget-availability${yearId ? `?yearId=${yearId}` : ''}`),
  procReqs: (status?: string, q?: string): Promise<any[]> => { const p = new URLSearchParams(); if (status) p.set('status', status); if (q) p.set('q', q); const s = p.toString(); return req(`/api/procurement/requisitions${s ? `?${s}` : ''}`); },
  procReq: (id: string): Promise<any> => req(`/api/procurement/requisitions/${id}`),
  procSaveReq: (dto: any) => req('/api/procurement/requisitions', { method: 'POST', body: JSON.stringify(dto) }),
  /* Build 50: who a requisition would go to, and whether their delegation covers it. */
  procReqApprovalPreview: (b: { lines?: any[]; amount?: number; nominatedApproverId?: string | null }): Promise<{ approverPosition: string | null; approver: string | null; limit: number | null; covers: boolean; warnings: string[] }> => req('/api/procurement/requisitions/approval-preview', { method: 'POST', body: JSON.stringify(b) }),
  procReqAction: (id: string, action: string, body: any = {}) => req(`/api/procurement/requisitions/${id}/${action}`, { method: 'POST', body: JSON.stringify(body) }),
  procConvertReq: (id: string, dto: any) => req(`/api/procurement/requisitions/${id}/convert`, { method: 'POST', body: JSON.stringify(dto) }),
  procPos: (status?: string, q?: string): Promise<any[]> => { const p = new URLSearchParams(); if (status) p.set('status', status); if (q) p.set('q', q); const s = p.toString(); return req(`/api/procurement/orders${s ? `?${s}` : ''}`); },
  procPo: (id: string): Promise<any> => req(`/api/procurement/orders/${id}`),
  /* Build 48: the codes, cost centres and the Org Structure's units a requisition may use. */
  procCodingOptions: (): Promise<{ orgUnits: Array<{ id: string; name: string; path: string }>; myOrgUnitId: string | null }> => req('/api/procurement/coding-options'),
  procSavePo: (dto: any) => req('/api/procurement/orders', { method: 'POST', body: JSON.stringify(dto) }),
  /* Build 59 (Changes v19): documents on a requisition or order, attached or linked from a repository. */
  procDocs: (entityCode: string, recordId: string): Promise<any> => req(`/api/procurement/documents?entityCode=${encodeURIComponent(entityCode)}&recordId=${encodeURIComponent(recordId)}`),
  procDocSearch: (q: string): Promise<any> => req(`/api/procurement/documents/search?q=${encodeURIComponent(q)}`),
  procDocLink: (b: any): Promise<any> => req('/api/procurement/documents/link', { method: 'POST', body: JSON.stringify(b) }),
  procDocUnlink: (id: string): Promise<any> => req(`/api/procurement/documents/link/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  procApprovalDocs: (approvalId: string): Promise<any> => req(`/api/procurement/approval-documents/${encodeURIComponent(approvalId)}`),
  procPoAction: (id: string, action: string, body: any = {}) => req(`/api/procurement/orders/${id}/${action}`, { method: 'POST', body: JSON.stringify(body) }),
  procCarryForward: (dto: any) => req('/api/procurement/carry-forward', { method: 'POST', body: JSON.stringify(dto) }),
  // building & planning / development assessment
  planStatuses: (): Promise<any[]> => req('/api/planning/statuses'),
  planReferralBodies: (): Promise<any[]> => req('/api/planning/referral-bodies'),
  planConditionLibrary: (category?: string, all?: boolean): Promise<any[]> => { const p = new URLSearchParams(); if (category) p.set('category', category); if (all) p.set('all', 'true'); const s = p.toString(); return req(`/api/planning/condition-library${s ? `?${s}` : ''}`); },
  planSaveCondition: (dto: any) => req('/api/planning/condition-library', { method: 'POST', body: JSON.stringify(dto) }),
  planRemoveCondition2: (id: string) => req(`/api/planning/condition-library/${id}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  planNotifyRecipients: (id: string): Promise<any[]> => req(`/api/planning/applications/${id}/notify-recipients`),
  planNotifyParties: (id: string, dto: any) => req(`/api/planning/applications/${id}/notify-parties`, { method: 'POST', body: JSON.stringify(dto) }),
  planSaveCustomFields: (id: string, customData: any) => req(`/api/planning/applications/${id}/custom-fields`, { method: 'POST', body: JSON.stringify({ customData }) }),
  planTypes: (): Promise<any[]> => req('/api/planning/types'),
  planSaveType: (dto: any) => req('/api/planning/types', { method: 'POST', body: JSON.stringify(dto) }),
  planDashboard: (): Promise<any> => req('/api/planning/dashboard'),
  planRegister: (q: { year?: string; determination?: string; q?: string } = {}): Promise<any[]> => { const p = new URLSearchParams(); if (q.year) p.set('year', q.year); if (q.determination) p.set('determination', q.determination); if (q.q) p.set('q', q.q); const s = p.toString(); return req(`/api/planning/register${s ? `?${s}` : ''}`); },
  /* How many determined applications the same filters really match. A
     determination register is a statutory disclosure, so a capped one that looks
     complete is worse here than on an internal list. */
  planRegisterCount: (q: { year?: string; determination?: string; q?: string } = {}): Promise<RegisterCount> => { const p = new URLSearchParams(); if (q.year) p.set('year', q.year); if (q.determination) p.set('determination', q.determination); if (q.q) p.set('q', q.q); const s = p.toString(); return req(`/api/planning/register/count${s ? `?${s}` : ''}`); },
  planStatistics: (): Promise<any> => req('/api/planning/statistics'),
  planApplications: (q: any = {}): Promise<any[]> => { const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); }); const s = p.toString(); return req(`/api/planning/applications${s ? `?${s}` : ''}`); },
  planApplication: (id: string): Promise<any> => req(`/api/planning/applications/${id}`),
  planByProperty: (propertyId: string): Promise<any[]> => req(`/api/planning/by-property/${propertyId}`),
  planLodge: (dto: any) => req('/api/planning/applications', { method: 'POST', body: JSON.stringify(dto) }),
  planAppAction: (id: string, action: string, body: any = {}) => req(`/api/planning/applications/${id}/${action}`, { method: 'POST', body: JSON.stringify(body) }),
  planRespondReferral: (refId: string, dto: any) => req(`/api/planning/referrals/${refId}/respond`, { method: 'POST', body: JSON.stringify(dto) }),
  planRemoveCondition: (condId: string) => req(`/api/planning/conditions/${condId}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  planPayFee: (feeId: string, dto: any = {}) => req(`/api/planning/fees/${feeId}/pay`, { method: 'POST', body: JSON.stringify(dto) }),
  /* The money on an application. `planFinance` is the same method the resident's
     Pay screen reads through the portal, so an officer and an applicant can
     never be looking at different numbers. */
  planFinance: (id: string) => req(`/api/planning/applications/${id}/finance`),
  planTakeCard: (id: string, dto: any) => req(`/api/planning/applications/${id}/pay`, { method: 'POST', body: JSON.stringify(dto) }),
  planRefund: (id: string, dto: any = {}) => req(`/api/planning/applications/${id}/refund`, { method: 'POST', body: JSON.stringify(dto) }),
  planPortalConfig: (): Promise<any> => req('/api/planning/portal/config'),
  planSavePortalConfig: (dto: any) => req('/api/planning/portal/config', { method: 'POST', body: JSON.stringify(dto) }),
  planPortalIngest: (dto: any) => req('/api/planning/portal/ingest', { method: 'POST', body: JSON.stringify(dto) }),
  // parties, properties, inspections, appeals, breaches, checklist, related
  planAddParty: (id: string, dto: any) => req(`/api/planning/applications/${id}/parties`, { method: 'POST', body: JSON.stringify(dto) }),
  planUpdateParty: (partyId: string, dto: any) => req(`/api/planning/parties/${partyId}`, { method: 'POST', body: JSON.stringify(dto) }),
  planRemoveParty: (partyId: string) => req(`/api/planning/parties/${partyId}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  planAddProperty: (id: string, dto: any) => req(`/api/planning/applications/${id}/properties`, { method: 'POST', body: JSON.stringify(dto) }),
  planRemoveProperty: (linkId: string) => req(`/api/planning/application-properties/${linkId}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  planAddInspection: (id: string, dto: any) => req(`/api/planning/applications/${id}/inspections`, { method: 'POST', body: JSON.stringify(dto) }),
  planRecordInspection: (inspId: string, dto: any) => req(`/api/planning/inspections/${inspId}/record`, { method: 'POST', body: JSON.stringify(dto) }),
  planRemoveInspection: (inspId: string) => req(`/api/planning/inspections/${inspId}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  planAddAppeal: (id: string, dto: any) => req(`/api/planning/applications/${id}/appeals`, { method: 'POST', body: JSON.stringify(dto) }),
  planUpdateAppeal: (appealId: string, dto: any) => req(`/api/planning/appeals/${appealId}`, { method: 'POST', body: JSON.stringify(dto) }),
  planAddBreach: (id: string, dto: any) => req(`/api/planning/applications/${id}/breaches`, { method: 'POST', body: JSON.stringify(dto) }),
  planUpdateBreach: (breachId: string, dto: any) => req(`/api/planning/breaches/${breachId}`, { method: 'POST', body: JSON.stringify(dto) }),
  /* Notices served about a breach. A notice is served on MORE THAN ONE party —
   * the owner and the occupier are not the same person — so recording service is
   * a row per party, and `planIssueBreachNotice` produces one document per party
   * and NONE for a party whose service record cannot be evidenced. The response
   * carries `refusals`, which the screen prints rather than swallowing. */
  planAddBreachNotice: (breachId: string, dto: any) => req(`/api/planning/breaches/${breachId}/notices`, { method: 'POST', body: JSON.stringify(dto) }),
  planUpdateBreachNotice: (noticeId: string, dto: any) => req(`/api/planning/breach-notices/${noticeId}`, { method: 'POST', body: JSON.stringify(dto) }),
  planRecordBreachService: (noticeId: string, dto: any) => req(`/api/planning/breach-notices/${noticeId}/service`, { method: 'POST', body: JSON.stringify(dto) }),
  planRemoveBreachService: (serviceId: string) => req(`/api/planning/breach-service/${serviceId}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  planIssueBreachNotice: (noticeId: string): Promise<{ documents: number; refused: number; refusals: Array<{ servedOn: string; missing: string[]; reason: string }>; warning: string | null }> =>
    req(`/api/planning/breach-notices/${noticeId}/issue`, { method: 'POST', body: JSON.stringify({}) }),
  planSetChecklistItem: (itemId: string, dto: any) => req(`/api/planning/checklist-items/${itemId}`, { method: 'POST', body: JSON.stringify(dto) }),
  planAddChecklistItem: (id: string, dto: any) => req(`/api/planning/applications/${id}/checklist`, { method: 'POST', body: JSON.stringify(dto) }),
  planRelated: (id: string): Promise<any[]> => req(`/api/planning/applications/${id}/related`),
  planCreateCertificate: (id: string, dto: any) => req(`/api/planning/applications/${id}/certificate`, { method: 'POST', body: JSON.stringify(dto) }),
  // statutory fee scales + saved quotes
  planFeeScales: (): Promise<any[]> => req('/api/planning/fee-scales'),
  planFeeScale: (id: string): Promise<any> => req(`/api/planning/fee-scales/${id}`),
  planSaveFeeScale: (dto: any) => req('/api/planning/fee-scales', { method: 'POST', body: JSON.stringify(dto) }),
  planCalculateFee: (cost: number, category?: string, scaleId?: string): Promise<any> => { const p = new URLSearchParams({ cost: String(cost) }); if (category) p.set('category', category); if (scaleId) p.set('scaleId', scaleId); return req(`/api/planning/calculate-fee?${p.toString()}`); },
  planQuotes: (id: string): Promise<any[]> => req(`/api/planning/applications/${id}/quotes`),
  planQuoteFee: (id: string, dto: any) => req(`/api/planning/applications/${id}/quote`, { method: 'POST', body: JSON.stringify(dto) }),
  planApplyQuote: (quoteId: string) => req(`/api/planning/quotes/${quoteId}/apply`, { method: 'POST', body: JSON.stringify({}) }),
  // developer contributions (s7.11 / s7.12)
  contribDashboard: (): Promise<any> => req('/api/contributions/dashboard'),
  contribPlans: (): Promise<any[]> => req('/api/contributions/plans'),
  contribPlan: (id: string): Promise<any> => req(`/api/contributions/plans/${id}`),
  contribSavePlan: (dto: any) => req('/api/contributions/plans', { method: 'POST', body: JSON.stringify(dto) }),
  contribSaveRate: (planId: string, dto: any) => req(`/api/contributions/plans/${planId}/rates`, { method: 'POST', body: JSON.stringify(dto) }),
  contribRemoveRate: (rateId: string) => req(`/api/contributions/rates/${rateId}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  contribAddExpenditure: (planId: string, dto: any) => req(`/api/contributions/plans/${planId}/expenditure`, { method: 'POST', body: JSON.stringify(dto) }),
  contribRemoveExpenditure: (expId: string) => req(`/api/contributions/expenditure/${expId}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  contribWorks: (planId: string): Promise<any[]> => req(`/api/contributions/plans/${planId}/works`),
  contribSaveWork: (planId: string, dto: any) => req(`/api/contributions/plans/${planId}/works`, { method: 'POST', body: JSON.stringify(dto) }),
  contribRemoveWork: (workId: string) => req(`/api/contributions/works/${workId}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  contribRecordInterest: (planId: string, dto: any) => req(`/api/contributions/plans/${planId}/interest`, { method: 'POST', body: JSON.stringify(dto) }),
  contribAnnualStatement: (year?: string): Promise<any> => req(`/api/contributions/annual-statement${year ? `?year=${encodeURIComponent(year)}` : ''}`),
  contribAnnualStatementUrl: (year?: string) => withToken(`${API_BASE}/api/contributions/annual-statement/print${year ? `?year=${encodeURIComponent(year)}` : ''}`),
  contribLevies: (q: { status?: string; planId?: string; q?: string } = {}): Promise<any[]> => { const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); }); const s = p.toString(); return req(`/api/contributions/levies${s ? `?${s}` : ''}`); },
  /** How many levies the same filters really match, and how much was levied and
   *  is still outstanding across all of them rather than across the visible 500. */
  contribLeviesCount: (q: { status?: string; planId?: string; q?: string } = {}): Promise<RegisterCount & { totalLevied: number; totalOutstanding: number }> => { const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); }); const s = p.toString(); return req(`/api/contributions/levies/count${s ? `?${s}` : ''}`); },
  /* --- THE WORKS SCHEDULE, AND WHERE A PLAN ACTUALLY STANDS ----------------
     `contribWorksSchedule` is the call to read before any other, because it is
     the question a council actually asks: not "what is in the open space plan"
     but "what are we building in 2027/28 and can we afford it". It crosses the
     plans, groups the works by the year the plan programmes them for, and
     carries each plan's POSITION beside them.

     THE POSITION IS WHAT WAS MISSING. A plan screen that showed a balance and a
     works list side by side left an officer to subtract one from the other in
     their head, which is how a plan that is four million short looks like a
     plan with two million in the bank. `shortfall` is against money held PLUS
     money levied and not yet paid, because a plan waiting on consents is not a
     plan that cannot be delivered.

     THERE IS NO CALL HERE THAT MOVES MONEY. A work is an intention, a levy is
     money owed and expenditure is money gone; the three were always separate
     and they stay separate. `contribWikAccept` is the closest thing to an
     exception and it is not one: it CREDITS a levy by the value the council
     certified, which is a contribution satisfied in works rather than a waiver,
     and the difference is the whole reason the table exists. */
  contribWorksSchedule: (q: { planId?: string; year?: string; status?: string; open?: string; noYear?: string; slipped?: string } = {}): Promise<any> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/contributions/works-schedule${s ? `?${s}` : ''}`);
  },
  contribPlanPosition: (planId: string): Promise<any> => req(`/api/contributions/plans/${planId}/position`),
  contribWorklist: (): Promise<any> => req('/api/contributions/worklist'),
  contribSettings: (): Promise<any> => req('/api/contributions/settings'),
  contribSaveSettings: (dto: any) => req('/api/contributions/settings', { method: 'PUT', body: JSON.stringify(dto) }),
  contribWorksInKind: (q: { planId?: string; status?: string; live?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/contributions/works-in-kind${s ? `?${s}` : ''}`);
  },
  contribWikOffer: (planId: string, dto: any) =>
    req(`/api/contributions/plans/${planId}/works-in-kind`, { method: 'POST', body: JSON.stringify(dto) }),
  contribWikAgree: (wikId: string, dto: any) =>
    req(`/api/contributions/works-in-kind/${wikId}/agree`, { method: 'POST', body: JSON.stringify(dto) }),
  contribWikDecline: (wikId: string, dto: any) =>
    req(`/api/contributions/works-in-kind/${wikId}/decline`, { method: 'POST', body: JSON.stringify(dto) }),
  contribWikAccept: (wikId: string, dto: any) =>
    req(`/api/contributions/works-in-kind/${wikId}/accept`, { method: 'POST', body: JSON.stringify(dto) }),
  contribByApplication: (appId: string): Promise<any[]> => req(`/api/contributions/by-application/${appId}`),
  contribLevy: (appId: string, dto: any) => req(`/api/contributions/applications/${appId}/levy`, { method: 'POST', body: JSON.stringify(dto) }),
  contribPayLevy: (levyId: string, dto: any = {}) => req(`/api/contributions/levies/${levyId}/pay`, { method: 'POST', body: JSON.stringify(dto) }),
  contribWaiveLevy: (levyId: string, dto: any) => req(`/api/contributions/levies/${levyId}/waive`, { method: 'POST', body: JSON.stringify(dto) }),
  contribRemoveLevy: (levyId: string) => req(`/api/contributions/levies/${levyId}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  /* BTC-SPEC-DC-01: the rest of the developer contributions module. One small
     client for its routes, all under /api/contributions, so the screens in
     ContributionsMore.tsx name the route they call and nothing else. */
  dcGet: (path: string, q: Record<string, any> = {}): Promise<any> => { const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v != null && v !== '') p.set(k, String(v)); }); const qs = p.toString(); return req(`/api/contributions/${path}${qs ? `?${qs}` : ''}`); },
  dcPost: (path: string, body: any = {}): Promise<any> => req(`/api/contributions/${path}`, { method: 'POST', body: JSON.stringify(body) }),
  dcPut: (path: string, body: any = {}): Promise<any> => req(`/api/contributions/${path}`, { method: 'PUT', body: JSON.stringify(body) }),
  dcUrl: (path: string, q: Record<string, any> = {}) => { const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v != null && v !== '') p.set(k, String(v)); }); const qs = p.toString(); return withToken(`${API_BASE}/api/contributions/${path}${qs ? `?${qs}` : ''}`); },
  // permits & approvals
  permitSummary: (): Promise<any> => req('/api/permits/summary'),
  permitTypes: (activeOnly = false): Promise<any[]> => req(`/api/permits/types${activeOnly ? '?activeOnly=true' : ''}`),
  permitSaveType: (dto: any) => req('/api/permits/types', { method: 'POST', body: JSON.stringify(dto) }),
  permitDeleteType: (id: string) => req(`/api/permits/types/${id}/delete`, { method: 'POST', body: JSON.stringify({}) }),
  permitTypeFields: (typeId: string): Promise<any[]> => req(`/api/permits/types/${typeId}/fields`),
  permitSaveTypeField: (dto: any) => req('/api/permits/type-fields', { method: 'POST', body: JSON.stringify(dto) }),
  permitDeleteTypeField: (id: string) => req(`/api/permits/type-fields/${id}/delete`, { method: 'POST', body: JSON.stringify({}) }),
  permitList: (q: { q?: string; category?: string; typeId?: string; status?: string; scope?: string } = {}): Promise<any[]> => { const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); }); const s = p.toString(); return req(`/api/permits/list${s ? `?${s}` : ''}`); },
  /* How many permits the same filters really match. A permit hidden behind the
     cap is one an officer can issue a second permit over the top of. */
  permitListCount: (q: { q?: string; category?: string; typeId?: string; status?: string; scope?: string } = {}): Promise<RegisterCount> => { const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); }); const s = p.toString(); return req(`/api/permits/list/count${s ? `?${s}` : ''}`); },
  permit: (id: string): Promise<any> => req(`/api/permits/${id}`),
  permitSave: (dto: any) => req('/api/permits', { method: 'POST', body: JSON.stringify(dto) }),
  permitAction: (id: string, action: string, dto: any = {}) => req(`/api/permits/${id}/${action}`, { method: 'POST', body: JSON.stringify(dto) }),
  permitAddFee: (id: string, dto: any) => req(`/api/permits/${id}/fees`, { method: 'POST', body: JSON.stringify(dto) }),
  permitPayFee: (feeId: string, dto: any = {}) => req(`/api/permits/fees/${feeId}/pay`, { method: 'POST', body: JSON.stringify(dto) }),
  permitRemoveFee: (feeId: string) => req(`/api/permits/fees/${feeId}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  /* Taking a card for a permit fee, at the counter or over the telephone. These
     are the same two routes the resident's own Pay screen goes through, so the
     amount on the officer's screen and the amount on the resident's phone are
     one number rather than two that agree most of the time. `permitPayFee`
     above is the other half of the counter: a fee receipted without a card
     (cash, or a payment taken elsewhere and recorded here). */
  permitFinance: (id: string): Promise<any> => req(`/api/permits/${id}/finance`),
  /* The permit's activity trail. It exists because an applicant can edit their
     own lodged application now, and the assessing officer has to be able to see
     that the words in front of them changed after they first read them. */
  permitHistory: (id: string): Promise<any[]> => req(`/api/permits/${id}/history`),
  permitTakeCard: (id: string, dto: any) => req(`/api/permits/${id}/pay`, { method: 'POST', body: JSON.stringify(dto) }),

  /* ---- PARKING PERMITS ------------------------------------------------------
   * Part of the Permits & Approvals module on the server (@PermModule), so it
   * is switched on and off with it, but its own screens: a parking scheme has
   * areas, street mappings, household entitlements, visitor quotas and a plate
   * check, none of which belongs on the general permit register.
   *
   * `parkCheck` is a POST that reads. A plate in a query string is written into
   * every proxy log between a handheld at the kerb and this server, and the
   * check also records a row, so it is not a read in the honest sense either. */
  parkSummary: (): Promise<any> => req('/api/parking/summary'),
  /* Eleven filters, passed through as whatever the screen set. The server
     names the ones it accepts and ignores the rest, so a filter box added to
     the screen reaches the query without a signature here having to list it. */
  parkPermits: (q: Record<string, string | undefined> = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString();
    return req(`/api/parking/permits${s ? `?${s}` : ''}`);
  },
  parkPermit: (id: string): Promise<any> => req(`/api/parking/permits/${id}`),
  parkCheck: (dto: { plate: string; areaId?: string | null; state?: string | null }): Promise<any> =>
    req('/api/parking/check', { method: 'POST', body: JSON.stringify(dto) }),
  parkCheckAreas: (): Promise<any[]> => req('/api/parking/check/areas'),
  parkChecks: (q: { plate?: string; limit?: number } = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    if (q.plate) p.set('plate', q.plate);
    if (q.limit) p.set('limit', String(q.limit));
    const s = p.toString();
    return req(`/api/parking/checks${s ? `?${s}` : ''}`);
  },
  parkAreas: (activeOnly = false): Promise<any[]> => req(`/api/parking/areas${activeOnly ? '?activeOnly=true' : ''}`),
  parkSaveArea: (dto: any) => req('/api/parking/areas', { method: 'POST', body: JSON.stringify(dto) }),
  parkDeleteArea: (id: string) => req(`/api/parking/areas/${id}`, { method: 'DELETE' }),
  parkAreaStreets: (areaId: string): Promise<any> => req(`/api/parking/areas/${areaId}/streets`),
  parkSaveAreaStreet: (dto: any) => req('/api/parking/area-streets', { method: 'POST', body: JSON.stringify(dto) }),
  parkDeleteAreaStreet: (id: string) => req(`/api/parking/area-streets/${id}`, { method: 'DELETE' }),
  parkStreets: (q: string): Promise<any[]> => req(`/api/parking/streets?q=${encodeURIComponent(q)}`),
  /* The council's identity arrangement. Read and saved under admin.config, for
     a stronger version of the reason the payment gateways are: these settings
     decide whether somebody gets a permit without an officer reading anything,
     and the credential can ask an issuing authority about a named person. */
  parkIdentitySettings: (): Promise<any> => req('/api/parking/identity/settings'),
  parkSaveIdentity: (dto: any) => req('/api/parking/identity/settings', { method: 'POST', body: JSON.stringify(dto) }),
  parkIdentityChecks: (customerId: string): Promise<any[]> => req(`/api/parking/identity/checks?customerId=${encodeURIComponent(customerId)}`),
  parkIdentityCheck: (dto: any) => req('/api/parking/identity/check', { method: 'POST', body: JSON.stringify(dto) }),
  parkBookOptions: (typeId: string, concession = false): Promise<any[]> =>
    req(`/api/parking/types/${typeId}/books${concession ? '?concession=true' : ''}`),
  parkTypes: (): Promise<any[]> => req('/api/parking/types'),
  parkSaveType: (dto: any) => req('/api/parking/types', { method: 'POST', body: JSON.stringify(dto) }),
  parkEntitlements: (typeId: string): Promise<any[]> => req(`/api/parking/types/${typeId}/entitlements`),
  parkSaveEntitlement: (dto: any) => req('/api/parking/entitlements', { method: 'POST', body: JSON.stringify(dto) }),
  parkDeleteEntitlement: (id: string) => req(`/api/parking/entitlements/${id}`, { method: 'DELETE' }),
  parkFees: (typeId: string): Promise<any[]> => req(`/api/parking/types/${typeId}/fees`),
  parkSaveFee: (dto: any) => req('/api/parking/fees', { method: 'POST', body: JSON.stringify(dto) }),
  parkDeleteFee: (id: string) => req(`/api/parking/fees/${id}`, { method: 'DELETE' }),
  parkDocumentKinds: (typeId?: string): Promise<any[]> => req(`/api/parking/document-kinds${typeId ? `?typeId=${encodeURIComponent(typeId)}` : ''}`),
  parkPropertyAreas: (propertyId: string): Promise<any> => req(`/api/parking/properties/${propertyId}/areas`),
  parkAssess: (dto: any): Promise<any> => req('/api/parking/assess', { method: 'POST', body: JSON.stringify(dto) }),
  parkApply: (dto: any): Promise<any> => req('/api/parking/apply', { method: 'POST', body: JSON.stringify(dto) }),
  parkVerifications: (): Promise<any[]> => req('/api/parking/verifications'),
  parkVerification: (id: string): Promise<any> => req(`/api/parking/verifications/${id}`),
  parkDecide: (id: string, dto: any) => req(`/api/parking/verifications/${id}/decide`, { method: 'POST', body: JSON.stringify(dto) }),
  parkAddEvidence: (id: string, dto: any) => req(`/api/parking/verifications/${id}/evidence`, { method: 'POST', body: JSON.stringify(dto) }),
  /* Raising the code and marking the letter posted are TWO calls because the
     gap between them is a mail run, and a resident waiting on a letter nobody
     put in the post is the one failure this scheme cannot see any other way. */
  parkRaisePostCode: (id: string): Promise<any> => req(`/api/parking/verifications/${id}/post-code`, { method: 'POST', body: JSON.stringify({}) }),
  parkMarkPosted: (id: string) => req(`/api/parking/verifications/${id}/post-code/sent`, { method: 'POST', body: JSON.stringify({}) }),
  parkIssue: (id: string, dto: any = {}) => req(`/api/parking/permits/${id}/issue`, { method: 'POST', body: JSON.stringify(dto) }),
  parkChangeVehicle: (id: string, dto: any) => req(`/api/parking/permits/${id}/vehicle`, { method: 'POST', body: JSON.stringify(dto) }),
  parkSuspend: (id: string, dto: any) => req(`/api/parking/permits/${id}/suspend`, { method: 'POST', body: JSON.stringify(dto) }),
  parkUnsuspend: (id: string) => req(`/api/parking/permits/${id}/unsuspend`, { method: 'POST', body: JSON.stringify({}) }),
  /* REPLACING A PERMIT. The quote is read first, with the reason, because the
     price and whether it is even allowed both depend on the reason: a council
     error is quoted at nil, and an expired permit is refused with a sentence
     saying to renew instead of paying to reprint. */
  parkReplacementQuote: (id: string, reason: string): Promise<any> =>
    req(`/api/parking/permits/${id}/replacement?reason=${encodeURIComponent(reason)}`),
  parkReplace: (id: string, dto: any) => req(`/api/parking/permits/${id}/replace`, { method: 'POST', body: JSON.stringify(dto) }),
  parkReplacements: (id: string): Promise<any[]> => req(`/api/parking/permits/${id}/replacements`),
  /* DELETING, WHICH IS NOT CANCELLING. The server refuses anything that was
     issued, paid for or checked against, and says which, so the screen does
     not have to work out the rule a second time and disagree with it. */
  parkDeletePermit: (id: string, reason: string) =>
    req(`/api/parking/permits/${id}?reason=${encodeURIComponent(reason)}`, { method: 'DELETE' }),
  parkDeleteCheck: (id: string, reason: string) =>
    req(`/api/parking/checks/${id}?reason=${encodeURIComponent(reason)}`, { method: 'DELETE' }),
  /* Which areas a permit type is issued for. No areas means every area, which
     is the default and the right answer for a council with one scheme. */
  parkTypeAreas: (id: string): Promise<any[]> => req(`/api/parking/types/${id}/areas`),
  parkSaveTypeAreas: (id: string, areaIds: string[]) =>
    req(`/api/parking/types/${id}/areas`, { method: 'POST', body: JSON.stringify({ areaIds }) }),
  /* The OTHER check: the number printed on the permit rather than the plate.
     A POST because the code is a secret and a query string is written into
     every proxy log between the handheld and the council. */
  parkCheckCode: (dto: { displayCode: string; code: string }): Promise<any> =>
    req('/api/parking/check-code', { method: 'POST', body: JSON.stringify(dto) }),
  /* Cancelling ends the vehicle links and releases the household's entitlement
     as well as setting a status, and says back what has been paid, because a
     fee already taken is the one consequence the screen cannot work out. */
  parkCancel: (id: string, dto: { reason: string }) => req(`/api/parking/permits/${id}/cancel`, { method: 'POST', body: JSON.stringify(dto) }),
  /* Amending an application the council is still assessing: the area and the
     three declared facts the assessment relied on. The vehicle is NOT here —
     it has its own call, which dates the change instead of overwriting it. */
  parkAmend: (id: string, dto: any) => req(`/api/parking/permits/${id}/amend`, { method: 'POST', body: JSON.stringify(dto) }),
  parkVisitorBalance: (propertyId: string): Promise<any> => req(`/api/parking/properties/${propertyId}/visitor-passes`),
  parkActivateDay: (dto: any): Promise<any> => req('/api/parking/visitor-passes', { method: 'POST', body: JSON.stringify(dto) }),
  parkCancelDay: (id: string) => req(`/api/parking/visitor-passes/${id}/cancel`, { method: 'POST', body: JSON.stringify({}) }),

  /* --- PENALTY NOTICES ----------------------------------------------------
     `infQuote` is the call worth knowing about: it asks what a notice for one
     offence WOULD be, for the financial year the OFFENCE falls in, and it is
     asked before the officer commits rather than after. The amount is never
     typed on this screen and never read off today's fee — that is the whole
     reason the quote exists as a route of its own. */
  infList: (q: { status?: string; category?: string; plate?: string; q?: string; overdue?: string; customerId?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/infringements${s ? `?${s}` : ''}`);
  },
  infSummary: (): Promise<any> => req('/api/infringements/summary'),
  infGet: (id: string): Promise<any> => req(`/api/infringements/${id}`),
  infOffences: (q: { category?: string; activeOnly?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/infringements/offences${s ? `?${s}` : ''}`);
  },
  infSaveOffence: (dto: any) => req('/api/infringements/offences', { method: 'POST', body: JSON.stringify(dto) }),
  infQuote: (offenceId: string, offenceAt: string, isCompany = false): Promise<any> =>
    req(`/api/infringements/quote?offenceId=${encodeURIComponent(offenceId)}&offenceAt=${encodeURIComponent(offenceAt)}${isCompany ? '&isCompany=true' : ''}`),
  infCreate: (dto: any) => req('/api/infringements', { method: 'POST', body: JSON.stringify(dto) }),
  infAmend: (id: string, dto: any) => req(`/api/infringements/${id}`, { method: 'PUT', body: JSON.stringify(dto) }),
  infIssue: (id: string, dto: any = {}) => req(`/api/infringements/${id}/issue`, { method: 'POST', body: JSON.stringify(dto) }),
  infServe: (id: string, dto: any) => req(`/api/infringements/${id}/serve`, { method: 'POST', body: JSON.stringify(dto) }),
  infWithdraw: (id: string, dto: any) => req(`/api/infringements/${id}/withdraw`, { method: 'POST', body: JSON.stringify(dto) }),
  infCaution: (id: string, dto: any) => req(`/api/infringements/${id}/caution`, { method: 'POST', body: JSON.stringify(dto) }),
  infCourtElection: (id: string, dto: any = {}) => req(`/api/infringements/${id}/court-election`, { method: 'POST', body: JSON.stringify(dto) }),
  infRefer: (id: string, dto: any = {}) => req(`/api/infringements/${id}/refer`, { method: 'POST', body: JSON.stringify(dto) }),
  infRequestReview: (id: string, dto: any) => req(`/api/infringements/${id}/reviews`, { method: 'POST', body: JSON.stringify(dto) }),
  infDecideReview: (reviewId: string, dto: any) => req(`/api/infringements/reviews/${reviewId}/decision`, { method: 'POST', body: JSON.stringify(dto) }),
  infNominate: (id: string, dto: any) => req(`/api/infringements/${id}/nominations`, { method: 'POST', body: JSON.stringify(dto) }),
  infDecideNomination: (nomId: string, dto: any) => req(`/api/infringements/nominations/${nomId}/decision`, { method: 'POST', body: JSON.stringify(dto) }),
  infEnforcementDue: (): Promise<any[]> => req('/api/infringements/enforcement-due'),
  infRemindersDue: (): Promise<any[]> => req('/api/infringements/reminders-due'),
  infMarkReminded: (ids: string[]) => req('/api/infringements/reminders-sent', { method: 'POST', body: JSON.stringify({ ids }) }),
  /* --- VENUE HIRE RULES (M18 BR-01 to BR-04, BR-06, BR-07, BR-17) --- */
  veGet: (path: string): Promise<any> => req(`/api/venue/events${path ? `/${path}` : ''}`),
  vePost: (path: string, dto: any): Promise<any> => req(`/api/venue/events${path ? `/${path}` : ''}`, { method: 'POST', body: JSON.stringify(dto || {}) }),
  vePut: (path: string, dto: any): Promise<any> => req(`/api/venue/events/${path}`, { method: 'PUT', body: JSON.stringify(dto || {}) }),
  veDelete: (path: string): Promise<any> => req(`/api/venue/events/${path}`, { method: 'DELETE' }),
  vpGet: (path: string): Promise<any> => req(`/api/venue/programs${path ? `/${path}` : ''}`),
  vpPost: (path: string, dto: any): Promise<any> => req(`/api/venue/programs${path ? `/${path}` : ''}`, { method: 'POST', body: JSON.stringify(dto || {}) }),
  vpPut: (path: string, dto: any): Promise<any> => req(`/api/venue/programs/${path}`, { method: 'PUT', body: JSON.stringify(dto || {}) }),
  lgGet: (path: string, q: Record<string, string> = {}): Promise<any> => req(`/api/legacy/${path}${Object.keys(q).length ? `?${new URLSearchParams(q).toString()}` : ''}`),
  stGet: (path: string, q: Record<string, string> = {}): Promise<any> => req(`/api/finance/statutory/${path}${Object.keys(q).length ? `?${new URLSearchParams(q).toString()}` : ''}`),
  stPost: (path: string, dto: any): Promise<any> => req(`/api/finance/statutory/${path}`, { method: 'POST', body: JSON.stringify(dto || {}) }),
  stPut: (path: string, dto: any): Promise<any> => req(`/api/finance/statutory/${path}`, { method: 'PUT', body: JSON.stringify(dto || {}) }),
  vhGet: (path: string): Promise<any> => req(`/api/venue/hire/${path}`),
  vhPost: (path: string, dto: any): Promise<any> => req(`/api/venue/hire/${path}`, { method: 'POST', body: JSON.stringify(dto || {}) }),
  vhPut: (path: string, dto: any): Promise<any> => req(`/api/venue/hire/${path}`, { method: 'PUT', body: JSON.stringify(dto || {}) }),
  infSettings: (): Promise<any> => req('/api/infringements/settings'),
  infStages: (): Promise<any> => req('/api/infringements/stages'),
  infSaveStageSettings: (dto: any) => req('/api/infringements/stages/settings', { method: 'PUT', body: JSON.stringify(dto) }),
  infSaveStage: (dto: any) => req('/api/infringements/stages', { method: 'POST', body: JSON.stringify(dto) }),
  infProgress: (dto: any): Promise<any> => req('/api/infringements/stages/progress', { method: 'POST', body: JSON.stringify(dto) }),
  infMailout: (dto: any): Promise<any> => req('/api/infringements/stages/mailout', { method: 'POST', body: JSON.stringify(dto) }),
  infTrialBalance: (q: Record<string, string> = {}): Promise<any> => req(`/api/infringements/stages/reports/trial-balance?${new URLSearchParams(q).toString()}`),
  infListing: (q: Record<string, string> = {}): Promise<any> => req(`/api/infringements/stages/reports/listing?${new URLSearchParams(q).toString()}`),
  infSaveSettings: (dto: any) => req('/api/infringements/settings', { method: 'PUT', body: JSON.stringify(dto) }),

  /* --- COMPANION ANIMALS ---------------------------------------------------
     `animalQuote` is the call worth knowing about, for the reason `infQuote` is: it
     asks what registering THIS animal under THIS category would cost, this
     year, and it refuses a desexed category on an animal that is not desexed.
     The amount is never typed on a screen, because a registration fee is set by
     the Regulation and part of what is collected is remitted to the Companion
     Animals Fund. */
  animalList: (q: { species?: string; status?: string; q?: string; microchip?: string; customerId?: string; propertyId?: string; unregistered?: string; declared?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/companion-animals${s ? `?${s}` : ''}`);
  },
  animalGet: (id: string): Promise<any> => req(`/api/companion-animals/${id}`),
  animalSummary: (): Promise<any> => req('/api/companion-animals/summary'),
  animalHistory: (q: Record<string, string>): Promise<any> => req(`/api/companion-animals/history?${new URLSearchParams(q).toString()}`),
  animalCategories: (): Promise<any[]> => req('/api/companion-animals/categories'),
  animalSave: (dto: any) => req('/api/companion-animals', { method: 'POST', body: JSON.stringify(dto) }),
  animalAmend: (id: string, dto: any) => req(`/api/companion-animals/${id}`, { method: 'PUT', body: JSON.stringify(dto) }),
  animalQuote: (animalId: string, categoryCode: string, extra: Record<string, string> = {}): Promise<any> =>
    req(`/api/companion-animals/quote?animalId=${encodeURIComponent(animalId)}&categoryCode=${encodeURIComponent(categoryCode)}${Object.keys(extra).length ? '&' + new URLSearchParams(extra).toString() : ''}`),
  animalRegister: (id: string, dto: any) => req(`/api/companion-animals/${id}/register`, { method: 'POST', body: JSON.stringify(dto) }),
  animalRenew: (registrationId: string, dto: any = {}) => req(`/api/companion-animals/registrations/${registrationId}/renew`, { method: 'POST', body: JSON.stringify(dto) }),
  animalRenewalsDue: (): Promise<any[]> => req('/api/companion-animals/renewals-due'),
  animalTransfer: (id: string, dto: any) => req(`/api/companion-animals/${id}/transfer`, { method: 'POST', body: JSON.stringify(dto) }),
  animalDeceased: (id: string, dto: any) => req(`/api/companion-animals/${id}/deceased`, { method: 'POST', body: JSON.stringify(dto) }),
  animalCarLodgement: (dto: any) => req('/api/companion-animals/car-lodgement', { method: 'POST', body: JSON.stringify(dto) }),
  animalAnnualReturn: (year?: string): Promise<any> =>
    req(`/api/companion-animals/annual-return${year ? `?year=${encodeURIComponent(year)}` : ''}`),
  // Declarations, as the process the Act makes them.
  animalDeclarations: (q: { stage?: string; declarationType?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/companion-animals/declarations${s ? `?${s}` : ''}`);
  },
  animalServeIntention: (animalId: string, dto: any) => req(`/api/companion-animals/${animalId}/intention`, { method: 'POST', body: JSON.stringify(dto) }),
  animalRecordObjection: (id: string, dto: any) => req(`/api/companion-animals/declarations/${id}/objection`, { method: 'POST', body: JSON.stringify(dto) }),
  animalDeclare: (id: string, dto: any = {}) => req(`/api/companion-animals/declarations/${id}/declare`, { method: 'POST', body: JSON.stringify(dto) }),
  animalRecordControls: (id: string, dto: any) => req(`/api/companion-animals/declarations/${id}/controls`, { method: 'POST', body: JSON.stringify(dto) }),
  animalRevoke: (id: string, dto: any) => req(`/api/companion-animals/declarations/${id}/revoke`, { method: 'POST', body: JSON.stringify(dto) }),
  animalRecordAppeal: (id: string, dto: any) => req(`/api/companion-animals/declarations/${id}/appeal`, { method: 'POST', body: JSON.stringify(dto) }),
  // Incidents.
  animalIncidents: (q: { kind?: string; animalId?: string; open?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/companion-animals/incidents${s ? `?${s}` : ''}`);
  },
  animalSaveIncident: (dto: any) => req('/api/companion-animals/incidents', { method: 'POST', body: JSON.stringify(dto) }),
  animalCloseIncident: (id: string, dto: any) => req(`/api/companion-animals/incidents/${id}/close`, { method: 'POST', body: JSON.stringify(dto) }),
  animalOlgReport: (id: string, dto: any = {}) => req(`/api/companion-animals/incidents/${id}/olg-report`, { method: 'POST', body: JSON.stringify(dto) }),
  // The pound.
  animalImpounds: (q: { open?: string; outcome?: string; species?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/companion-animals/impounds${s ? `?${s}` : ''}`);
  },
  animalImpound: (dto: any) => req('/api/companion-animals/impounds', { method: 'POST', body: JSON.stringify(dto) }),
  animalIdentifyImpounded: (id: string, dto: any) => req(`/api/companion-animals/impounds/${id}/identify`, { method: 'POST', body: JSON.stringify(dto) }),
  animalNotifyOwner: (id: string, dto: any) => req(`/api/companion-animals/impounds/${id}/notify`, { method: 'POST', body: JSON.stringify(dto) }),
  animalReclaimQuote: (id: string): Promise<any> => req(`/api/companion-animals/impounds/${id}/reclaim-quote`),
  animalReclaim: (id: string, dto: any) => req(`/api/companion-animals/impounds/${id}/reclaim`, { method: 'POST', body: JSON.stringify(dto) }),
  animalCloseImpound: (id: string, dto: any) => req(`/api/companion-animals/impounds/${id}/outcome`, { method: 'POST', body: JSON.stringify(dto) }),
  animalSettings: (): Promise<any> => req('/api/companion-animals/settings'),
  animalSaveSettings: (dto: any) => req('/api/companion-animals/settings', { method: 'PUT', body: JSON.stringify(dto) }),

  /* --- REGULATORY ORDERS AND NOTICES --------------------------------------
     `ordConfirmType` is the call worth knowing about. An order cannot be given
     from a catalogue row nobody at the council has confirmed against the Act,
     and a row cannot be confirmed without a provision on it, so this one tick
     is what makes the council the author of its own citations rather than this
     product. Correcting a provision afterwards clears the confirmation, and
     `ordSaveType` says so in its own response.

     `ordGive` is the one with the refusals behind it: a confirmed type, the
     reasons, a notice of intention whose period has closed, and every
     representation considered and decided on. The screen does not try to
     pre-empt any of them; it asks, and shows the server's sentence. */
  ordList: (q: { stage?: string; compliance?: string; act?: string; orderTypeId?: string; propertyId?: string; customerId?: string; overdue?: string; search?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/orders${s ? `?${s}` : ''}`);
  },
  ordGet: (id: string): Promise<any> => req(`/api/orders/${id}`),
  ordSummary: (): Promise<any> => req('/api/orders/summary'),
  ordWorklist: (): Promise<any> => req('/api/orders/worklist'),
  ordForProperty: (propertyId: string): Promise<any[]> => req(`/api/orders/for-property/${propertyId}`),
  ordTypes: (q: { act?: string; confirmed?: string; active?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/orders/types${s ? `?${s}` : ''}`);
  },
  ordSaveType: (dto: any) => req('/api/orders/types', { method: 'POST', body: JSON.stringify(dto) }),
  ordConfirmType: (id: string) => req(`/api/orders/types/${id}/confirm`, { method: 'POST', body: JSON.stringify({}) }),
  ordOpen: (dto: any) => req('/api/orders', { method: 'POST', body: JSON.stringify(dto) }),
  ordAmend: (id: string, dto: any) => req(`/api/orders/${id}`, { method: 'PUT', body: JSON.stringify(dto) }),
  ordServeIntention: (id: string, dto: any) => req(`/api/orders/${id}/intention`, { method: 'POST', body: JSON.stringify(dto) }),
  ordExtendRepresentations: (id: string, dto: any) => req(`/api/orders/${id}/extend-representations`, { method: 'POST', body: JSON.stringify(dto) }),
  ordAddRepresentation: (id: string, dto: any) => req(`/api/orders/${id}/representations`, { method: 'POST', body: JSON.stringify(dto) }),
  ordConsiderRepresentation: (repId: string, dto: any) => req(`/api/orders/representations/${repId}/consider`, { method: 'POST', body: JSON.stringify(dto) }),
  ordDecide: (id: string, dto: any) => req(`/api/orders/${id}/decide`, { method: 'POST', body: JSON.stringify(dto) }),
  ordGive: (id: string, dto: any) => req(`/api/orders/${id}/give`, { method: 'POST', body: JSON.stringify(dto) }),
  ordExtend: (id: string, dto: any) => req(`/api/orders/${id}/extend`, { method: 'POST', body: JSON.stringify(dto) }),
  ordWithdraw: (id: string, dto: any) => req(`/api/orders/${id}/withdraw`, { method: 'POST', body: JSON.stringify(dto) }),
  ordRevoke: (id: string, dto: any) => req(`/api/orders/${id}/revoke`, { method: 'POST', body: JSON.stringify(dto) }),
  ordAppeal: (id: string, dto: any) => req(`/api/orders/${id}/appeal`, { method: 'POST', body: JSON.stringify(dto) }),
  ordRecordService: (id: string, dto: any) => req(`/api/orders/${id}/service`, { method: 'POST', body: JSON.stringify(dto) }),
  ordRemoveService: (serviceId: string) => req(`/api/orders/service/${serviceId}`, { method: 'DELETE' }),
  ordAddInspection: (id: string, dto: any) => req(`/api/orders/${id}/inspections`, { method: 'POST', body: JSON.stringify(dto) }),
  ordRecordWork: (id: string, dto: any) => req(`/api/orders/${id}/work`, { method: 'POST', body: JSON.stringify(dto) }),
  ordChargeWork: (workId: string, dto: any = {}) => req(`/api/orders/work/${workId}/charge`, { method: 'POST', body: JSON.stringify(dto) }),
  ordLinkPenaltyNotice: (id: string, dto: any) => req(`/api/orders/${id}/penalty-notice`, { method: 'POST', body: JSON.stringify(dto) }),
  ordSettings: (): Promise<any> => req('/api/orders/settings'),
  ordSaveSettings: (dto: any) => req('/api/orders/settings', { method: 'PUT', body: JSON.stringify(dto) }),

  /* --- FOOD AND HEALTH INSPECTIONS -----------------------------------------
     THERE IS NO CALL HERE THAT SETS A STAR RATING, and that is the thing to
     know before adding one. The score is derived from the findings:
     `healthAddItem` and `healthRemoveItem` move it, `healthInspection` reads
     it, and the stars come from the council's own bands in `healthSettings`. A
     method that posted a rating would make the certificate in the window and
     the inspection report behind it able to say different things.

     `healthDecideReview` is the one with the refusal worth knowing about. The
     officer who awarded the score cannot decide the review of it, and the
     server refuses that BY NAME as well as by permission, because a permission
     split does not help at a council where one person holds both. The screen
     does not try to work it out; it asks, and shows the sentence.

     `healthPublished` and `healthAnnualReturn` PREPARE and do not send. LGERP
     has no public face and transmits nothing to the Food Authority: both say so
     in the response as well as on the screen. */
  healthList: (q: { kind?: string; status?: string; riskClassId?: string; customerId?: string; propertyId?: string; stars?: string; due?: string; unrated?: string; search?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/health${s ? `?${s}` : ''}`);
  },
  healthGet: (id: string): Promise<any> => req(`/api/health/${id}`),
  healthSummary: (): Promise<any> => req('/api/health/summary'),
  healthWorklist: (): Promise<any> => req('/api/health/worklist'),
  healthForProperty: (propertyId: string): Promise<any[]> => req(`/api/health/for-property/${propertyId}`),
  healthAnnualReturn: (year?: string): Promise<any> => req(`/api/health/annual-return${year ? `?year=${encodeURIComponent(year)}` : ''}`),
  healthPublished: (): Promise<any> => req('/api/health/published'),
  healthSettings: (): Promise<any> => req('/api/health/settings'),
  healthSaveSettings: (dto: any) => req('/api/health/settings', { method: 'PUT', body: JSON.stringify(dto) }),
  healthRiskClasses: (q: { active?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/health/risk-classes${s ? `?${s}` : ''}`);
  },
  healthSaveRiskClass: (dto: any) => req('/api/health/risk-classes', { method: 'POST', body: JSON.stringify(dto) }),
  healthCreate: (dto: any) => req('/api/health', { method: 'POST', body: JSON.stringify(dto) }),
  healthUpdate: (id: string, dto: any) => req(`/api/health/${id}`, { method: 'PUT', body: JSON.stringify(dto) }),
  healthInspect: (id: string, dto: any) => req(`/api/health/${id}/inspections`, { method: 'POST', body: JSON.stringify(dto) }),
  healthChargeRatingReview: (id: string) => req(`/api/health/${id}/rating-review-charge`, { method: 'POST', body: JSON.stringify({}) }),
  healthInspection: (inspId: string): Promise<any> => req(`/api/health/inspections/${inspId}`),
  healthAddItem: (inspId: string, dto: any) => req(`/api/health/inspections/${inspId}/items`, { method: 'POST', body: JSON.stringify(dto) }),
  healthRemoveItem: (itemId: string) => req(`/api/health/items/${itemId}`, { method: 'DELETE' }),
  healthRectifyItem: (itemId: string, dto: any = {}) => req(`/api/health/items/${itemId}/rectify`, { method: 'POST', body: JSON.stringify(dto) }),
  healthIssueCertificate: (inspId: string) => req(`/api/health/inspections/${inspId}/certificate`, { method: 'POST', body: JSON.stringify({}) }),
  healthReturnCertificate: (inspId: string) => req(`/api/health/inspections/${inspId}/certificate`, { method: 'DELETE' }),
  healthLinkOrder: (inspId: string, dto: any) => req(`/api/health/inspections/${inspId}/order`, { method: 'POST', body: JSON.stringify(dto) }),
  healthLinkNotice: (inspId: string, dto: any) => req(`/api/health/inspections/${inspId}/penalty-notice`, { method: 'POST', body: JSON.stringify(dto) }),
  healthChargeInspection: (inspId: string, dto: any = {}) => req(`/api/health/inspections/${inspId}/charge`, { method: 'POST', body: JSON.stringify(dto) }),
  healthRequestReview: (inspId: string, dto: any) => req(`/api/health/inspections/${inspId}/review`, { method: 'POST', body: JSON.stringify(dto) }),
  healthDecideReview: (reviewId: string, dto: any) => req(`/api/health/reviews/${reviewId}/decide`, { method: 'POST', body: JSON.stringify(dto) }),

  /* --- POOL BARRIERS AND ANNUAL FIRE SAFETY STATEMENTS ----------------------
     Two registers on one permission switch, because they are the same shape of
     problem: a document the COUNCIL DID NOT WRITE, and a clock the council
     keeps anyway. A certificate of compliance can come from a private
     certifier; an annual fire safety statement is issued by the owner on an
     accredited practitioner's assessment. In both halves the council's record
     is of what arrived, who signed it, and when the next one is owed.

     `poolSaleCheck` is the call worth reading before any other. It does not
     answer "is there a certificate": it reports FOUR separate bases on which a
     property may lawfully be sold or leased, one of which (a relevant
     occupation certificate) comes back `held: null` because this register
     cannot see it and will not pretend to. A screen that collapsed that to a
     tick would tell a conveyancer something the council does not know.

     `fireReceive` DELIBERATELY ACCEPTS A DEFECTIVE STATEMENT. A statement that
     names no practitioner, or that the owner signed as their own assessor,
     still arrived, and the council's record of having received it is the fact
     the owner will later rely on. It comes back with `warnings`, every one a
     sentence; `fireAccept` is the separate act, on its own permission, and
     `fireReturn` sends it back WITHOUT MOVING THE DUE DATE.

     Nothing in this module prints a citation, a penalty or a fee amount. The
     published council programmes and the commentary read while it was built
     disagree with each other about the thresholds, the categories and the
     deadlines, so every figure is a council setting and the one thing a council
     confirms is which pool classes the Act requires, because that figure goes
     into a statutory annual report. `poolAnnualReturn` is counted off CONFIRMED
     classes alone and says so when none is confirmed. */
  poolList: (q: { status?: string; poolKind?: string; classId?: string; customerId?: string; propertyId?: string; due?: string; uncertified?: string; exempt?: string; unregistered?: string; search?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/pools${s ? `?${s}` : ''}`);
  },
  poolGet: (id: string): Promise<any> => req(`/api/pools/${id}`),
  poolSummary: (): Promise<any> => req('/api/pools/summary'),
  poolWorklist: (): Promise<any> => req('/api/pools/worklist'),
  poolAnnualReturn: (year?: string): Promise<any> => req(`/api/pools/annual-return${year ? `?year=${encodeURIComponent(year)}` : ''}`),
  poolForProperty: (propertyId: string): Promise<any[]> => req(`/api/pools/for-property/${propertyId}`),
  poolSaleCheck: (id: string): Promise<any> => req(`/api/pools/${id}/sale-check`),
  poolSettings: (): Promise<any> => req('/api/pools/settings'),
  poolSaveSettings: (dto: any) => req('/api/pools/settings', { method: 'PUT', body: JSON.stringify(dto) }),
  poolClasses: (q: { active?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/pools/classes${s ? `?${s}` : ''}`);
  },
  poolSaveClass: (dto: any) => req('/api/pools/classes', { method: 'POST', body: JSON.stringify(dto) }),
  poolConfirmClass: (id: string) => req(`/api/pools/classes/${id}/confirm`, { method: 'POST', body: JSON.stringify({}) }),
  poolCreate: (dto: any) => req('/api/pools', { method: 'POST', body: JSON.stringify(dto) }),
  poolUpdate: (id: string, dto: any) => req(`/api/pools/${id}`, { method: 'PUT', body: JSON.stringify(dto) }),
  poolInspect: (id: string, dto: any) => req(`/api/pools/${id}/inspections`, { method: 'POST', body: JSON.stringify(dto) }),
  poolGrantExemption: (id: string, dto: any) => req(`/api/pools/${id}/exemption`, { method: 'POST', body: JSON.stringify(dto) }),
  poolRevokeExemption: (id: string, dto: any = {}) => req(`/api/pools/${id}/exemption`, { method: 'DELETE', body: JSON.stringify(dto) }),
  poolInspection: (inspId: string): Promise<any> => req(`/api/pools/inspections/${inspId}`),
  poolAddDefect: (inspId: string, dto: any) => req(`/api/pools/inspections/${inspId}/defects`, { method: 'POST', body: JSON.stringify(dto) }),
  poolRemoveDefect: (defectId: string) => req(`/api/pools/defects/${defectId}`, { method: 'DELETE' }),
  poolRectifyDefect: (defectId: string, dto: any = {}) => req(`/api/pools/defects/${defectId}/rectify`, { method: 'POST', body: JSON.stringify(dto) }),
  poolIssueCertificate: (inspId: string) => req(`/api/pools/inspections/${inspId}/certificate`, { method: 'POST', body: JSON.stringify({}) }),
  poolVoidCertificate: (inspId: string, dto: any) => req(`/api/pools/inspections/${inspId}/certificate`, { method: 'DELETE', body: JSON.stringify(dto) }),
  poolLinkOrder: (inspId: string, dto: any) => req(`/api/pools/inspections/${inspId}/order`, { method: 'POST', body: JSON.stringify(dto) }),
  poolLinkNotice: (inspId: string, dto: any) => req(`/api/pools/inspections/${inspId}/penalty-notice`, { method: 'POST', body: JSON.stringify(dto) }),
  poolChargeInspection: (inspId: string, dto: any = {}) => req(`/api/pools/inspections/${inspId}/charge`, { method: 'POST', body: JSON.stringify(dto) }),

  fireList: (q: { status?: string; source?: string; buildingClass?: string; customerId?: string; propertyId?: string; overdue?: string; neverLodged?: string; noSchedule?: string; search?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/fire-safety${s ? `?${s}` : ''}`);
  },
  fireGet: (id: string): Promise<any> => req(`/api/fire-safety/${id}`),
  fireSummary: (): Promise<any> => req('/api/fire-safety/summary'),
  fireWorklist: (): Promise<any> => req('/api/fire-safety/worklist'),
  fireSchedule: (id: string): Promise<any> => req(`/api/fire-safety/${id}/schedule`),
  fireForProperty: (propertyId: string): Promise<any[]> => req(`/api/fire-safety/for-property/${propertyId}`),
  fireCreate: (dto: any) => req('/api/fire-safety', { method: 'POST', body: JSON.stringify(dto) }),
  fireUpdate: (id: string, dto: any) => req(`/api/fire-safety/${id}`, { method: 'PUT', body: JSON.stringify(dto) }),
  fireSaveMeasure: (id: string, dto: any) => req(`/api/fire-safety/${id}/measures`, { method: 'POST', body: JSON.stringify(dto) }),
  fireRemoveMeasure: (measureId: string) => req(`/api/fire-safety/measures/${measureId}`, { method: 'DELETE' }),
  fireReceive: (id: string, dto: any) => req(`/api/fire-safety/${id}/statements`, { method: 'POST', body: JSON.stringify(dto) }),
  fireStatement: (stmtId: string): Promise<any> => req(`/api/fire-safety/statements/${stmtId}`),
  fireRecheck: (stmtId: string): Promise<any> => req(`/api/fire-safety/statements/${stmtId}/check`),
  fireAccept: (stmtId: string, dto: any = {}) => req(`/api/fire-safety/statements/${stmtId}/accept`, { method: 'POST', body: JSON.stringify(dto) }),
  fireReturn: (stmtId: string, dto: any) => req(`/api/fire-safety/statements/${stmtId}/return`, { method: 'POST', body: JSON.stringify(dto) }),
  fireLinkOrder: (stmtId: string, dto: any) => req(`/api/fire-safety/statements/${stmtId}/order`, { method: 'POST', body: JSON.stringify(dto) }),
  fireLinkNotice: (stmtId: string, dto: any) => req(`/api/fire-safety/statements/${stmtId}/penalty-notice`, { method: 'POST', body: JSON.stringify(dto) }),
  fireChargeStatement: (stmtId: string, dto: any = {}) => req(`/api/fire-safety/statements/${stmtId}/charge`, { method: 'POST', body: JSON.stringify(dto) }),

  /* --- SUNDRY-DEBTOR COLLECTIONS --------------------------------------------
     The ladder, the arrangement, and the two things that stop the clock.

     `colRegister` is the call to read before any other, because it is the ONE
     answer to "who is going to be written to". It carries `willChase` and
     `skipReason` per debtor, computed in the same place the run reads them, so
     the screen an officer sees before pressing the button says exactly what the
     button will do. A preview produced by different code from the execution is
     a preview that can be wrong, and this product has been bitten by that once
     already.

     THERE IS NO CALL HERE THAT SETS A DUNNING STAGE, and that is the shape to
     keep. The step a debtor is at falls out of the council's own ladder rows
     and the age of the oldest invoice the council is entitled to chase. A
     method that posted a stage would let an officer put somebody on the final
     notice by hand, which is how a council ends up unable to say why a demand
     went out.

     `colSaveStage` is the one with the refusal worth knowing about: clearing a
     step's wording SWITCHES SENDING OFF, because a notice with nothing in it is
     worse than no notice, and the answer says so. */
  colRegister: (q: { chaseable?: string } = {}): Promise<any> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/collections/register${s ? `?${s}` : ''}`);
  },
  colSummary: (): Promise<any> => req('/api/collections/summary'),
  colWorklist: (): Promise<any> => req('/api/collections/worklist'),
  colForDebtor: (debtorId: string): Promise<any> => req(`/api/collections/for-debtor/${debtorId}`),
  colSettings: (): Promise<any> => req('/api/collections/settings'),
  colSaveSettings: (dto: any) => req('/api/collections/settings', { method: 'PUT', body: JSON.stringify(dto) }),
  colStages: (q: { active?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/collections/stages${s ? `?${s}` : ''}`);
  },
  colSaveStage: (dto: any) => req('/api/collections/stages', { method: 'POST', body: JSON.stringify(dto) }),
  colRemoveStage: (id: string) => req(`/api/collections/stages/${id}`, { method: 'DELETE' }),
  colArrangements: (q: { status?: string; debtorId?: string; live?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/collections/arrangements${s ? `?${s}` : ''}`);
  },
  colArrangement: (id: string): Promise<any> => req(`/api/collections/arrangements/${id}`),
  colRequestArrangement: (debtorId: string, dto: any) =>
    req(`/api/collections/debtors/${debtorId}/arrangements`, { method: 'POST', body: JSON.stringify(dto) }),
  colDecideArrangement: (id: string, dto: any) =>
    req(`/api/collections/arrangements/${id}/decide`, { method: 'POST', body: JSON.stringify(dto) }),
  colBreakArrangement: (id: string, dto: any) =>
    req(`/api/collections/arrangements/${id}/break`, { method: 'POST', body: JSON.stringify(dto) }),
  colCancelArrangement: (id: string, dto: any) =>
    req(`/api/collections/arrangements/${id}/cancel`, { method: 'POST', body: JSON.stringify(dto) }),
  colQueries: (q: { status?: string; debtorId?: string; invoiceId?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString(); return req(`/api/collections/queries${s ? `?${s}` : ''}`);
  },
  colRaiseQuery: (invoiceId: string, dto: any) =>
    req(`/api/collections/invoices/${invoiceId}/queries`, { method: 'POST', body: JSON.stringify(dto) }),
  colAnswerQuery: (id: string, dto: any) =>
    req(`/api/collections/queries/${id}/answer`, { method: 'POST', body: JSON.stringify(dto) }),
  colWithdrawQuery: (id: string, dto: any = {}) =>
    req(`/api/collections/queries/${id}/withdraw`, { method: 'POST', body: JSON.stringify(dto) }),
  colHold: (debtorId: string, dto: any) =>
    req(`/api/collections/debtors/${debtorId}/hold`, { method: 'POST', body: JSON.stringify(dto) }),
  colRelease: (debtorId: string, dto: any = {}) =>
    req(`/api/collections/debtors/${debtorId}/hold`, { method: 'DELETE', body: JSON.stringify(dto) }),
  colRefer: (debtorId: string, dto: any) =>
    req(`/api/collections/debtors/${debtorId}/refer`, { method: 'POST', body: JSON.stringify(dto) }),

  /* Give a permit payment back, in full or in part. The refund itself runs
     through PaymentsService like every other module's, so the reversing journal
     and the already-refunded guard are the same ones; what the permit route adds
     is reopening the fee when the WHOLE payment goes back, so the permit owes
     again and can be paid again. */
  permitRefund: (id: string, dto: any = {}) => req(`/api/permits/${id}/refund`, { method: 'POST', body: JSON.stringify(dto) }),
  permitAddCondition: (id: string, dto: any) => req(`/api/permits/${id}/conditions`, { method: 'POST', body: JSON.stringify(dto) }),
  permitRemoveCondition: (condId: string) => req(`/api/permits/conditions/${condId}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  permitSaveInspection: (id: string, dto: any) => req(`/api/permits/${id}/inspections`, { method: 'POST', body: JSON.stringify(dto) }),
  permitRemoveInspection: (inspId: string) => req(`/api/permits/inspections/${inspId}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  permitSaveCustomFields: (id: string, customData: any) => req(`/api/permits/${id}/custom-fields`, { method: 'POST', body: JSON.stringify({ customData }) }),
  permitExpireOverdue: () => req('/api/permits/expire-overdue', { method: 'POST', body: JSON.stringify({}) }),
  // standing journals
  finStanding: (): Promise<any[]> => req('/api/finance/standing'),
  finSaveStanding: (dto: any) => req('/api/finance/standing', { method: 'POST', body: JSON.stringify(dto) }),
  finDeleteStanding: (id: string) => req(`/api/finance/standing/${id}`, { method: 'DELETE' }),
  finPostStanding: (id: string, date?: string) => req(`/api/finance/standing/${id}/post`, { method: 'POST', body: JSON.stringify({ date }) }),
  finRunDueStanding: () => req('/api/finance/standing/run-due', { method: 'POST', body: JSON.stringify({}) }),
  // batch import
  finBatchImport: (rows: any[], preview: boolean) => req('/api/finance/journals/batch', { method: 'POST', body: JSON.stringify({ rows, preview }) }),
  // commitments
  finCommitments: (status?: string): Promise<any[]> => req(`/api/finance/commitments${status ? `?status=${status}` : ''}`),
  finSaveCommitment: (dto: any) => req('/api/finance/commitments', { method: 'POST', body: JSON.stringify(dto) }),
  finSetCommitmentStatus: (id: string, status: string) => req(`/api/finance/commitments/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  // year-end close
  finCloseYear: (financialYearId: string, appropriations: any[]) => req('/api/finance/close-year', { method: 'POST', body: JSON.stringify({ financialYearId, appropriations }) }),

  // Cash & Investment register (s625)
  investments: (status?: string): Promise<any[]> => req(`/api/investments${status ? `?status=${status}` : ''}`),
  investment: (id: string): Promise<any> => req(`/api/investments/${id}`),
  investmentReport: (asAt?: string): Promise<any> => req(`/api/investments/report${asAt ? `?asAt=${asAt}` : ''}`),
  saveInvestment: (dto: any) => req('/api/investments', { method: 'POST', body: JSON.stringify(dto) }),
  investmentInterest: (id: string, dto: any) => req(`/api/investments/${id}/interest`, { method: 'POST', body: JSON.stringify(dto) }),
  closeInvestment: (id: string, dto: any) => req(`/api/investments/${id}/close`, { method: 'PATCH', body: JSON.stringify(dto) }),
  // Loans / borrowings register
  borrowings: (status?: string): Promise<any[]> => req(`/api/borrowings${status ? `?status=${status}` : ''}`),
  borrowing: (id: string): Promise<any> => req(`/api/borrowings/${id}`),
  borrowingsSummary: (): Promise<any> => req('/api/borrowings/summary'),
  /* M07 WP02.11, .12, .21, .22, .23 */
  borrowingsPeriodReport: (from: string, to: string) => req(`/api/borrowings/period-report?from=${from}&to=${to}`),
  borrowingsInterestAllocation: (from: string, to: string) => req(`/api/borrowings/interest-allocation?from=${from}&to=${to}`),
  debtServiceModel: (years = 10) => req(`/api/borrowings/debt-service-model?years=${years}`),
  raiseRepaymentBills: (asAt: string) => req('/api/borrowings/raise-bills', { method: 'POST', body: JSON.stringify({ asAt }) }),
  drawdownBorrowing: (id: string) => req(`/api/borrowings/${id}/drawdown`, { method: 'POST', body: '{}' }),
  leaseLiabilities: () => req('/api/borrowings/leases'),
  leaseLiability: (id: string) => req(`/api/borrowings/leases/${id}`),
  saveLeaseLiability: (b: any) => req('/api/borrowings/leases', { method: 'POST', body: JSON.stringify(b) }),
  payLeasePayment: (pid: string) => req(`/api/borrowings/leases/payments/${pid}/pay`, { method: 'POST', body: '{}' }),
  investmentsMaturing: (days = 30) => req(`/api/investments/maturing?days=${days}`),
  saveBorrowing: (dto: any) => req('/api/borrowings', { method: 'POST', body: JSON.stringify(dto) }),
  payBorrowingRepayment: (rid: string, dto: any = {}) => req(`/api/borrowings/repayments/${rid}/pay`, { method: 'POST', body: JSON.stringify(dto) }),

  // cost centres / functions
  finCostCentres: (): Promise<any[]> => req('/api/finance/cost-centres'),
  /* --- BUDGETING AND THE LTFP (M18) --- */
  budYears: (): Promise<any[]> => req('/api/budget/years'),
  /* Build 50 (Changes v13): variations at a review, and the report for council. */
  budVariations: (versionId: string): Promise<any[]> => req(`/api/budget/versions/${versionId}/variations`),
  budRequestVariation: (versionId: string, dto: any): Promise<any> => req(`/api/budget/versions/${versionId}/variations`, { method: 'POST', body: JSON.stringify(dto) }),
  budCouncilReport: (versionId: string): Promise<any> => req(`/api/budget/versions/${versionId}/council-report`),
  /* Build 51 (Changes v14): budget settings, fiscal periods, the worksheet, review rounds and the QBRS. */
  budSettings: (): Promise<any> => req('/api/budget/settings'),
  /* Build 52 (Changes v15): GL Setup, tracking categories, budget vs actual on the Budget Preparation model, payroll costing. */
  finSetupSettings: (): Promise<any> => req('/api/finance/setup/settings'),
  finSetupSaveSettings: (dto: any): Promise<any> => req('/api/finance/setup/settings', { method: 'PUT', body: JSON.stringify(dto) }),
  finSetupYears: (): Promise<any[]> => req('/api/finance/setup/years'),
  finSetupRebuild: (yearId: string, dto: any): Promise<any> => req(`/api/finance/setup/years/${yearId}/rebuild-periods`, { method: 'POST', body: JSON.stringify(dto) }),
  trkCategories: (): Promise<any[]> => req('/api/finance/setup/tracking'),
  trkSaveCategory: (dto: any): Promise<any> => req('/api/finance/setup/tracking/categories', { method: 'POST', body: JSON.stringify(dto) }),
  trkSaveValue: (dto: any): Promise<any> => req('/api/finance/setup/tracking/values', { method: 'POST', body: JSON.stringify(dto) }),
  trkRemoveValue: (id: string): Promise<any> => req(`/api/finance/setup/tracking/values/${id}`, { method: 'DELETE' }),
  trkImport: (categoryId: string, source: string): Promise<any> => req(`/api/finance/setup/tracking/categories/${categoryId}/import`, { method: 'POST', body: JSON.stringify({ source }) }),
  trkRules: (accountId?: string): Promise<any[]> => req(`/api/finance/setup/tracking/rules${accountId ? `?accountId=${accountId}` : ''}`),
  trkSaveRule: (dto: any): Promise<any> => req('/api/finance/setup/tracking/rules', { method: 'POST', body: JSON.stringify(dto) }),
  trkRemoveRule: (id: string): Promise<any> => req(`/api/finance/setup/tracking/rules/${id}`, { method: 'DELETE' }),
  trkFields: (q: { accountId?: string; accountCode?: string; date?: string }): Promise<any[]> => req(`/api/finance/setup/tracking/fields?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as any).toString()}`),
  trkEnquiry: (q: Record<string, string>): Promise<any> => req(`/api/finance/setup/tracking/enquiry?${new URLSearchParams(q).toString()}`),
  trkEnquiryCsvUrl: (q: Record<string, string>): string => withToken(`${API_BASE}/api/finance/setup/tracking/enquiry.csv?${new URLSearchParams(q).toString()}`),
  budActuals: (q: Record<string, any>, mine = false): Promise<any> => req(`/api/budget/actuals${mine ? '/mine' : ''}?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString()}`),
  payCosting: (employeeId: string): Promise<any> => req(`/api/payroll/employees/${employeeId}/costing`),
  paySaveCosting: (employeeId: string, dto: any): Promise<any> => req(`/api/payroll/employees/${employeeId}/costing`, { method: 'PUT', body: JSON.stringify(dto) }),
  budSaveSettings: (dto: any): Promise<any> => req('/api/budget/settings', { method: 'PUT', body: JSON.stringify(dto) }),
  budPeriods: (yearId: string): Promise<any> => req(`/api/budget/years/${yearId}/periods`),
  budWorksheet: (versionId: string, segs: Record<string, boolean>): Promise<any> => req(`/api/budget/versions/${versionId}/worksheet?${new URLSearchParams(Object.entries(segs).map(([k, v]) => [k, String(v)])).toString()}`),
  budSaveLinePeriods: (lineId: string, dto: any): Promise<any> => req(`/api/budget/lines/${lineId}/periods`, { method: 'PUT', body: JSON.stringify(dto) }),
  budRounds: (versionId: string): Promise<any[]> => req(`/api/budget/versions/${versionId}/reviews`),
  budCreateRound: (versionId: string, dto: any): Promise<any> => req(`/api/budget/versions/${versionId}/reviews`, { method: 'POST', body: JSON.stringify(dto) }),
  budRound: (id: string): Promise<any> => req(`/api/budget/reviews/${id}`),
  budUpdateRound: (id: string, dto: any): Promise<any> => req(`/api/budget/reviews/${id}`, { method: 'PUT', body: JSON.stringify(dto) }),
  budRoundVariation: (id: string, dto: any): Promise<any> => req(`/api/budget/reviews/${id}/variations`, { method: 'POST', body: JSON.stringify(dto) }),
  budWithdrawVariation: (id: string): Promise<any> => req(`/api/budget/variations/${id}/withdraw`, { method: 'POST', body: '{}' }),
  budRoundChain: (id: string, ccId: string, nomineeEmployeeId?: string): Promise<any> => req(`/api/budget/reviews/${id}/chain/${ccId}${nomineeEmployeeId ? `?nomineeEmployeeId=${encodeURIComponent(nomineeEmployeeId)}` : ''}`),
  budSubmitRound: (id: string, ccId: string, dto: any): Promise<any> => req(`/api/budget/reviews/${id}/submit/${ccId}`, { method: 'POST', body: JSON.stringify(dto) }),
  budQbrs: (id: string): Promise<any> => req(`/api/budget/reviews/${id}/qbrs`),
  budQbrsUrl: (id: string): string => withToken(`${API_BASE}/api/budget/reviews/${id}/qbrs.html`),
  budQbrsLines: (): Promise<any> => req('/api/budget/qbrs-lines'),
  budSaveQbrsLine: (accountId: string, line: string | null): Promise<any> => req(`/api/budget/qbrs-lines/${accountId}`, { method: 'PUT', body: JSON.stringify({ line }) }),
  opsAcknowledge: (checkKey: string, note: string, days: number): Promise<any> => req('/api/ops/health/acknowledge', { method: 'POST', body: JSON.stringify({ checkKey, note, days }) }),
  opsUnacknowledge: (checkKey: string): Promise<any> => req(`/api/ops/health/acknowledge/${encodeURIComponent(checkKey)}`, { method: 'DELETE' }),
  opsDismissDeadLetters: (note: string, queue?: string): Promise<any> => req('/api/ops/health/dead-letters/dismiss', { method: 'POST', body: JSON.stringify({ note, queue }) }),
  opsRetryDeadLetters: (queue?: string): Promise<any> => req('/api/ops/health/dead-letters/retry', { method: 'POST', body: JSON.stringify({ queue }) }),
  backupsRemove: (id: string, deleteFile: boolean, note: string): Promise<any> => req(`/api/ops/backups/${id}`, { method: 'DELETE', body: JSON.stringify({ deleteFile, note }) }),
  budCouncilReportUrl: (versionId: string): string => withToken(`${API_BASE}/api/budget/versions/${versionId}/council-report.html`),
  /* The four-part account number: Cost Centre-Natural Account-Project-Sub Project. */
  finCodingSegments: (): Promise<any> => req('/api/finance/coding-segments'),
  finCheckAccountString: (text: string): Promise<any> => req(`/api/finance/account-string/check?text=${encodeURIComponent(text)}`),
  finProjects: (): Promise<any[]> => req('/api/finance/projects'),
  finSaveProject: (dto: any): Promise<any> => req('/api/finance/projects', { method: 'POST', body: JSON.stringify(dto) }),
  finSaveSubProject: (projectId: string, dto: any): Promise<any> => req(`/api/finance/projects/${projectId}/sub-projects`, { method: 'POST', body: JSON.stringify(dto) }),
  budOfficers: (): Promise<any[]> => req('/api/budget/officers'),
  budHierarchy: (): Promise<any[]> => req('/api/budget/hierarchy'),
  budSaveHierarchy: (id: string, dto: any) => req(`/api/budget/hierarchy/${id}`, { method: 'PUT', body: JSON.stringify(dto) }),
  budPhasing: (): Promise<any[]> => req('/api/budget/phasing'),
  budVersions: (financialYearId?: string): Promise<any[]> => req(`/api/budget/versions${financialYearId ? `?financialYearId=${financialYearId}` : ''}`),
  budCreateVersion: (dto: any): Promise<any> => req('/api/budget/versions', { method: 'POST', body: JSON.stringify(dto) }),
  budVersion: (id: string): Promise<any> => req(`/api/budget/versions/${id}`),
  budLock: (id: string, lock: boolean) => req(`/api/budget/versions/${id}/${lock ? 'lock' : 'unlock'}`, { method: 'POST', body: '{}' }),
  budPush: (id: string): Promise<any> => req(`/api/budget/versions/${id}/push`, { method: 'POST', body: '{}' }),
  budAllocate: (id: string, preview: boolean): Promise<any> => req(`/api/budget/versions/${id}/allocate`, { method: 'POST', body: JSON.stringify({ preview }) }),
  budSensitivity: (id: string): Promise<any> => req(`/api/budget/versions/${id}/sensitivity`),
  budHistory: (id: string): Promise<any[]> => req(`/api/budget/versions/${id}/history`),
  budSaveLine: (versionId: string, dto: any): Promise<any> => req(`/api/budget/versions/${versionId}/lines`, { method: 'POST', body: JSON.stringify(dto) }),
  budLineDetail: (id: string): Promise<any[]> => req(`/api/budget/lines/${id}/detail`),
  budRemoveLine: (id: string) => req(`/api/budget/lines/${id}`, { method: 'DELETE' }),
  budSubmit: (versionId: string, ccId: string) => req(`/api/budget/versions/${versionId}/submissions/${ccId}/submit`, { method: 'POST', body: '{}' }),
  budDecide: (versionId: string, ccId: string, dto: any) => req(`/api/budget/versions/${versionId}/submissions/${ccId}/decision`, { method: 'POST', body: JSON.stringify(dto) }),
  budSalarySettings: (): Promise<any> => req('/api/budget/salary/settings'),
  budSaveSalarySettings: (dto: any) => req('/api/budget/salary/settings', { method: 'PUT', body: JSON.stringify(dto) }),
  budSalaryChange: (versionId: string, dto: any) => req(`/api/budget/versions/${versionId}/salary-changes`, { method: 'POST', body: JSON.stringify(dto) }),
  budRemoveSalaryChange: (id: string) => req(`/api/budget/salary-changes/${id}`, { method: 'DELETE' }),
  budSalaryModel: (versionId: string): Promise<any> => req(`/api/budget/versions/${versionId}/salary-model`),
  budApplySalaryModel: (versionId: string): Promise<any> => req(`/api/budget/versions/${versionId}/salary-model`, { method: 'POST', body: '{}' }),
  budMine: (q: Record<string, string> = {}): Promise<any> => req(`/api/budget/mine?${new URLSearchParams(q).toString()}`),
  budTransactions: (q: Record<string, string>): Promise<any[]> => req(`/api/budget/transactions?${new URLSearchParams(q).toString()}`),
  ltfpModels: (): Promise<any[]> => req('/api/budget/ltfp'),
  ltfpCreate: (dto: any): Promise<any> => req('/api/budget/ltfp', { method: 'POST', body: JSON.stringify(dto) }),
  ltfpModel: (id: string): Promise<any> => req(`/api/budget/ltfp/${id}`),
  ltfpSaveScenario: (id: string, dto: any): Promise<any> => req(`/api/budget/ltfp/${id}/scenarios`, { method: 'POST', body: JSON.stringify(dto) }),
  ltfpSaveAssumptions: (sid: string, assumptions: any[]) => req(`/api/budget/ltfp/scenarios/${sid}/assumptions`, { method: 'PUT', body: JSON.stringify({ assumptions }) }),
  ltfpProjection: (id: string, scenarioId?: string): Promise<any> => req(`/api/budget/ltfp/${id}/projection${scenarioId ? `?scenarioId=${scenarioId}` : ''}`),
  ltfpCompare: (id: string): Promise<any> => req(`/api/budget/ltfp/${id}/compare`),
  ltfpReconcile: (id: string): Promise<any> => req(`/api/budget/ltfp/${id}/reconcile`),
  ltfpAccept: (id: string, dto: any) => req(`/api/budget/ltfp/${id}/accept`, { method: 'POST', body: JSON.stringify(dto) }),
  ltfpCopy: (id: string, dto: any): Promise<any> => req(`/api/budget/ltfp/${id}/copy`, { method: 'POST', body: JSON.stringify(dto) }),
  ltfpHistory: (id: string): Promise<any[]> => req(`/api/budget/ltfp/${id}/history`),
  finSaveCostCentre: (dto: any) => req('/api/finance/cost-centres', { method: 'POST', body: JSON.stringify(dto) }),
  finDeleteCostCentre: (id: string) => req(`/api/finance/cost-centres/${id}`, { method: 'DELETE' }),
  finByFunction: (yearId?: string): Promise<any> => req(`/api/finance/by-function${yearId ? `?yearId=${yearId}` : ''}`),

  // BAS / GST worksheet
  finGst: (from?: string, to?: string): Promise<any> => req(`/api/finance/gst${from || to ? `?${from ? `from=${from}&` : ''}${to ? `to=${to}` : ''}` : ''}`),
  finBas: (from?: string, to?: string): Promise<any> => req(`/api/finance/bas${from || to ? `?${from ? `from=${from}&` : ''}${to ? `to=${to}` : ''}` : ''}`),
  finSaveBasPeriod: (dto: any) => req('/api/finance/bas/period', { method: 'POST', body: JSON.stringify(dto) }),
  finBasReportUrl: (from?: string, to?: string) => withToken(`${API_BASE}/api/finance/reports/bas${from || to ? `?${from ? `from=${from}&` : ''}${to ? `to=${to}` : ''}` : ''}`),
  finWithholding: (from?: string, to?: string): Promise<any> => req(`/api/finance/withholding${from || to ? `?${from ? `from=${from}&` : ''}${to ? `to=${to}` : ''}` : ''}`),
  finWithholdingBalance: (): Promise<any> => req('/api/finance/withholding/balance'),
  finRemitWithholding: (dto: any = {}) => req('/api/finance/withholding/remit', { method: 'POST', body: JSON.stringify(dto) }),
  finTpar: (year?: string): Promise<any> => req(`/api/finance/tpar${year ? `?year=${encodeURIComponent(year)}` : ''}`),
  finTparReportUrl: (year?: string) => withToken(`${API_BASE}/api/finance/reports/tpar${year ? `?year=${encodeURIComponent(year)}` : ''}`),
  finTparCsvUrl: (year?: string) => withToken(`${API_BASE}/api/finance/reports/tpar.csv${year ? `?year=${encodeURIComponent(year)}` : ''}`),

  // bank reconciliation
  finBankAccounts: (): Promise<any[]> => req('/api/finance/bank-accounts'),
  finBankRecs: (accountId?: string): Promise<any[]> => req(`/api/finance/bank-rec${accountId ? `?accountId=${accountId}` : ''}`),
  finBankRec: (id: string): Promise<any> => req(`/api/finance/bank-rec/${id}`),
  finCreateBankRec: (dto: any) => req('/api/finance/bank-rec', { method: 'POST', body: JSON.stringify(dto) }),
  finImportBankLines: (id: string, rows: any[]) => req(`/api/finance/bank-rec/${id}/import`, { method: 'POST', body: JSON.stringify({ rows }) }),
  finBankAutoMatch: (id: string) => req(`/api/finance/bank-rec/${id}/auto-match`, { method: 'POST' }),
  finBankMatchLine: (lineId: string, entryId: string) => req(`/api/finance/bank-rec/lines/${lineId}/match`, { method: 'POST', body: JSON.stringify({ entryId }) }),
  finBankUnmatchLine: (lineId: string) => req(`/api/finance/bank-rec/lines/${lineId}/unmatch`, { method: 'POST' }),
  finCompleteBankRec: (id: string) => req(`/api/finance/bank-rec/${id}/complete`, { method: 'POST' }),

  // printable report links (open in a new tab)
  finReportUrl: (kind: 'chart-of-accounts' | 'trial-balance' | 'general-ledger' | 'by-function' | 'gst', yearId?: string) =>
    withToken(`${API_BASE}/api/finance/reports/${kind}${yearId ? `?yearId=${yearId}` : ''}`),
  finGstReportUrl: (from?: string, to?: string) => withToken(`${API_BASE}/api/finance/reports/gst${from || to ? `?${from ? `from=${from}&` : ''}${to ? `to=${to}` : ''}` : ''}`),
  finReportCsvUrl: (kind: 'chart-of-accounts' | 'trial-balance' | 'general-ledger' | 'by-function', yearId?: string) =>
    withToken(`${API_BASE}/api/finance/reports/${kind}.csv${yearId ? `?yearId=${yearId}` : ''}`),

  // ---- Accounts Receivable ---------------------------------------------------
  arSummary: (): Promise<any> => req('/api/ar/summary'),
  arReconcile: (): Promise<any> => req('/api/ar/reconcile'),
  arCategories: (): Promise<any[]> => req('/api/ar/categories'),
  arAged: (): Promise<any> => req('/api/ar/aged'),
  arDebtors: (q?: string): Promise<any[]> => req(`/api/ar/debtors${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  arDebtor: (id: string): Promise<any> => req(`/api/ar/debtors/${id}`),
  arSaveDebtor: (dto: any) => req('/api/ar/debtors', { method: 'POST', body: JSON.stringify(dto) }),
  arStatementUrl: (id: string) => withToken(`${API_BASE}/api/ar/debtors/${id}/statement`),
  arEmailStatement: (id: string, dto: any = {}) => req(`/api/ar/debtors/${id}/email-statement`, { method: 'POST', body: JSON.stringify(dto) }),
  arEmailInvoice: (id: string, dto: any = {}) => req(`/api/ar/invoices/${id}/email`, { method: 'POST', body: JSON.stringify(dto) }),
  arDunning: (): Promise<any> => req('/api/ar/dunning'),
  arDunningRuns: (): Promise<any[]> => req('/api/ar/dunning/runs'),
  arDunningRun: (dto: any) => req('/api/ar/dunning/run', { method: 'POST', body: JSON.stringify(dto) }),
  /**
   * One debtor's complete dunning trail: every reminder and demand recorded
   * against them, with the stage, the overdue balance the demand was made for,
   * whether it went by email and to which address, and the run it belonged to.
   *
   * IT IS REACHED, AND THIS IS WHERE FROM. This method and `ar.dunningHistory`
   * behind it both existed for a long time with NO SCREEN in apps/web rendering
   * either, which is how a census came to report the endpoint as unreachable.
   * It is drawn as the "Reminders and demands sent" table in `DebtorView` in
   * ArWorkspace.tsx, the debtor drawer that opens from the AR Debtors register,
   * so an officer asked on the telephone what the council has sent somebody can
   * answer from the debtor's own record. The long note beside its load in that
   * file says why it belongs there rather than on the collections screen.
   *
   * Uncapped by design, and the drawer says so: it is one debtor's own rows off
   * idx_ar_dunning_action_debtor. Nothing in the resident app calls it, because a
   * record of money demands made to a person belongs behind the finance module
   * and nowhere else; db/artest.js asserts both halves of that.
   */
  arDunningHistory: (id: string): Promise<any[]> => req(`/api/ar/debtors/${id}/dunning-history`),
  arDunningNoticeUrl: (id: string, stage?: string) => withToken(`${API_BASE}/api/ar/dunning/${id}/notice${stage ? `?stage=${stage}` : ''}`),
  arInvoices: (debtorId?: string, status?: string): Promise<any[]> => req(`/api/ar/invoices${debtorId || status ? `?${debtorId ? `debtorId=${debtorId}&` : ''}${status ? `status=${status}` : ''}` : ''}`),
  /** How many sundry invoices the same filters really match, and how much is
   *  still owed across all of them rather than across the 500 the register shows. */
  arInvoicesCount: (debtorId?: string, status?: string): Promise<RegisterCount & { totalOutstanding: number }> => req(`/api/ar/invoices/count${debtorId || status ? `?${debtorId ? `debtorId=${debtorId}&` : ''}${status ? `status=${status}` : ''}` : ''}`),
  arInvoice: (id: string): Promise<any> => req(`/api/ar/invoices/${id}`),
  arCreateInvoice: (dto: any) => req('/api/ar/invoices', { method: 'POST', body: JSON.stringify(dto) }),
  arCancelInvoice: (id: string) => req(`/api/ar/invoices/${id}/cancel`, { method: 'POST' }),
  arWriteOff: (id: string, amount: number) => req(`/api/ar/invoices/${id}/writeoff`, { method: 'POST', body: JSON.stringify({ amount }) }),
  arInvoiceUrl: (id: string) => withToken(`${API_BASE}/api/ar/invoices/${id}/print`),
  /* THE SAME DOCUMENT AS A FILE THE COUNCIL CAN SEND.
     Every printable document in this product answers to `?format=pdf` — one
     interceptor over all of them (apps/api/src/common/pdf.interceptor.ts) — so
     this takes any of the print URLs above and asks for the PDF instead of
     adding a second helper per document. The parameter means nothing on a route
     that was never a page, so it is safe on a CSV or an ABA link too. */
  // ---- Reminders (what falls due, and what the council sends about it) -----
  reminders: (): Promise<any> => req('/api/reminders'),
  saveReminder: (dto: any): Promise<any> => req('/api/reminders', { method: 'POST', body: JSON.stringify(dto) }),
  remindersSent: (watchKey?: string): Promise<any[]> => req(`/api/reminders/sent${watchKey ? `?watchKey=${encodeURIComponent(watchKey)}` : ''}`),
  remindersUpcoming: (watchKey: string, leadDays?: number): Promise<any> =>
    req(`/api/reminders/upcoming?watchKey=${encodeURIComponent(watchKey)}${leadDays == null ? '' : `&leadDays=${leadDays}`}`),
  runReminders: (): Promise<any> => req('/api/reminders/run', { method: 'POST' }),
  asPdf: (url: string) => `${url}${url.includes('?') ? '&' : '?'}format=pdf`,
  arReceipt: (dto: any) => req('/api/ar/receipts', { method: 'POST', body: JSON.stringify(dto) }),
  arCreditNote: (dto: any) => req('/api/ar/credit-notes', { method: 'POST', body: JSON.stringify(dto) }),
  arInterest: (dto: any) => req('/api/ar/interest-run', { method: 'POST', body: JSON.stringify(dto) }),
  arStanding: (): Promise<any[]> => req('/api/ar/standing'),
  arSaveStanding: (dto: any) => req('/api/ar/standing', { method: 'POST', body: JSON.stringify(dto) }),
  arPostStanding: (id: string, date?: string) => req(`/api/ar/standing/${id}/post`, { method: 'POST', body: JSON.stringify({ date }) }),
  arRunDueStanding: () => req('/api/ar/standing/run-due', { method: 'POST', body: JSON.stringify({}) }),

  // ---- Accounts Payable ----
  /* M09: accounts payable controls, reports, capture and import */
  apSettings: () => req('/api/ap/settings'),
  apSaveSettings: (b: any) => req('/api/ap/settings', { method: 'PUT', body: JSON.stringify(b) }),
  apFlags: () => req('/api/ap/supplier-flags'),
  apSaveFlag: (b: any) => req('/api/ap/supplier-flags', { method: 'PUT', body: JSON.stringify(b) }),
  apAwaiting: () => req('/api/ap/bills/awaiting-approval'),
  apDecideBill: (id: string, b: any) => req(`/api/ap/bills/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  apBillApprovals: (id: string) => req(`/api/ap/bills/${id}/approvals`),
  apCapture: (b: any) => req('/api/ap/bills/capture', { method: 'POST', body: JSON.stringify(b) }),
  apImportBills: (b: any) => req('/api/ap/bills/import', { method: 'POST', body: JSON.stringify(b) }),
  apCancelPayment: (id: string, reason: string) => req(`/api/ap/payments/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }),
  apEmailRemittances: (b: any) => req('/api/ap/remittances/email', { method: 'POST', body: JSON.stringify(b) }),
  apPaymentRuns: () => req('/api/ap/payment-runs'),
  apCreditorPayments: (id: string) => req(`/api/ap/creditors/${id}/payments`),
  apBankFileUrl: (runId: string) => withToken(`${API_BASE}/api/ap/payment-run/${runId}/bank-file.csv`),
  apReport: (name: string, q: Record<string, string> = {}) => req(`/api/ap/reports/${name}?${new URLSearchParams(q).toString()}`),
  apContractorSuperFileUrl: (from: string, to: string) => withToken(`${API_BASE}/api/ap/reports/contractor-super.csv?from=${from}&to=${to}`),
  procMatchInvoice: (b: any) => req('/api/procurement/match-invoice', { method: 'POST', body: JSON.stringify(b) }),
  procBands: () => req('/api/procurement/quote-bands'),
  procSaveBands: (bands: any[]) => req('/api/procurement/quote-bands', { method: 'PUT', body: JSON.stringify({ bands }) }),
  procPanels: () => req('/api/procurement/panels'),
  procSavePanel: (b: any) => req('/api/procurement/panels', { method: 'PUT', body: JSON.stringify(b) }),
  procRfq: (id: string) => req(`/api/procurement/rfq/${id}`),
  procSaveRfq: (id: string, b: any) => req(`/api/procurement/rfq/${id}`, { method: 'PUT', body: JSON.stringify(b) }),
  procInviteRfq: (id: string, b: any) => req(`/api/procurement/rfq/${id}/invite`, { method: 'POST', body: JSON.stringify(b) }),
  procEvaluation: (id: string) => req(`/api/procurement/rfq/${id}/evaluation`),
  procScoreResponse: (id: string, b: any) => req(`/api/procurement/rfq/responses/${id}/score`, { method: 'POST', body: JSON.stringify(b) }),
  procRfqToPo: (id: string, b: any) => req(`/api/procurement/rfq/${id}/purchase-order`, { method: 'POST', body: JSON.stringify(b) }),
  procKpis: (contractId: string) => req(`/api/procurement/contracts/${contractId}/kpis`),
  procSaveKpi: (contractId: string, b: any) => req(`/api/procurement/contracts/${contractId}/kpis`, { method: 'PUT', body: JSON.stringify(b) }),
  procRecordKpi: (kpiId: string, b: any) => req(`/api/procurement/kpis/${kpiId}/results`, { method: 'POST', body: JSON.stringify(b) }),
  procReport: (name: string, q: Record<string, string> = {}) => req(`/api/procurement/reports/${name}?${new URLSearchParams(q).toString()}`),
  procClaims: () => req('/api/procurement/claims'),
  procReimburse: (id: string, b: any = {}) => req(`/api/procurement/claims/${id}/reimburse`, { method: 'POST', body: JSON.stringify(b) }),
  /* M10: purchasing cards */
  pcCards: () => req('/api/pcard/cards'),
  pcSaveCard: (b: any) => req('/api/pcard/cards', { method: 'PUT', body: JSON.stringify(b) }),
  pcImport: (b: any) => req('/api/pcard/statements', { method: 'POST', body: JSON.stringify(b) }),
  pcStatements: () => req('/api/pcard/statements'),
  pcReconciliation: (id: string) => req(`/api/pcard/statements/${id}/reconciliation`),
  pcSettle: (id: string, b: any = {}) => req(`/api/pcard/statements/${id}/settle`, { method: 'POST', body: JSON.stringify(b) }),
  pcTxns: (q: Record<string, string> = {}) => req(`/api/pcard/transactions?${new URLSearchParams(q).toString()}`),
  pcCode: (id: string, b: any) => req(`/api/pcard/transactions/${id}/code`, { method: 'POST', body: JSON.stringify(b) }),
  pcSupervisor: (id: string, b: any) => req(`/api/pcard/transactions/${id}/supervisor`, { method: 'POST', body: JSON.stringify(b) }),
  pcFinance: (id: string, b: any) => req(`/api/pcard/transactions/${id}/finance`, { method: 'POST', body: JSON.stringify(b) }),
  pcHistory: (id: string) => req(`/api/pcard/transactions/${id}/history`),
  pcMonthly: (month: string) => req(`/api/pcard/reports/monthly?month=${month}`),
  pcUnreconciled: () => req('/api/pcard/reports/unreconciled'),
  /* M11: payroll groups, files, elected members and reports */
  payGroups: () => req('/api/payroll/groups'),
  paySaveGroup: (b: any) => req('/api/payroll/groups', { method: 'PUT', body: JSON.stringify(b) }),
  paySaveEmployeeDetails: (id: string, b: any) => req(`/api/payroll/employees/${id}/details`, { method: 'PUT', body: JSON.stringify(b) }),
  payIncomplete: () => req('/api/payroll/employees/incomplete'),
  payBankFileUrl: (id: string) => withToken(`${API_BASE}/api/payroll/runs/${id}/bank-file.csv`),
  payEmailPayslips: (id: string) => req(`/api/payroll/runs/${id}/email-payslips`, { method: 'POST' }),
  payMemberPayment: (b: any) => req('/api/payroll/elected-members/payments', { method: 'POST', body: JSON.stringify(b) }),
  paySaveFbt: (b: any) => req('/api/payroll/fbt', { method: 'PUT', body: JSON.stringify(b) }),
  payHistory: (id: string): Promise<any[]> => req(`/api/payroll/employees/${id}/history`),
  paySaveSuper: (id: string, b: any) => req(`/api/payroll/employees/${id}/super`, { method: 'PUT', body: JSON.stringify(b) }),
  paySettings: (): Promise<any> => req('/api/payroll/settings'),
  paySaveSettings: (b: any) => req('/api/payroll/settings', { method: 'PUT', body: JSON.stringify(b) }),
  paySuperStreamUrl: (id: string) => withToken(`${API_BASE}/api/payroll/runs/${id}/superstream.csv`),
  payRemittanceUrl: (id: string, code: string) => withToken(`${API_BASE}/api/payroll/runs/${id}/remittance/${encodeURIComponent(code)}.csv`),
  payFinalPay: (id: string, b: any) => req(`/api/payroll/employees/${id}/final-pay`, { method: 'POST', body: JSON.stringify(b) }),
  xpPayCodes: (all = false): Promise<any[]> => req(`/api/payroll/external/pay-codes${all ? '?all=true' : ''}`),
  xpSavePayCode: (b: any) => req('/api/payroll/external/pay-codes', { method: 'POST', body: JSON.stringify(b) }),
  xpPreview: (q: Record<string, string>): Promise<any> => req(`/api/payroll/external/preview?${new URLSearchParams(q).toString()}`),
  xpExport: (b: any) => req('/api/payroll/external/exports', { method: 'POST', body: JSON.stringify(b) }),
  xpExports: (): Promise<any[]> => req('/api/payroll/external/exports'),
  xpFileUrl: (id: string) => withToken(`${API_BASE}/api/payroll/external/exports/${id}/file.csv`),
  xpReconciliation: (id: string): Promise<any> => req(`/api/payroll/external/exports/${id}/reconciliation`),
  xpResult: (id: string, b: any) => req(`/api/payroll/external/exports/${id}/result`, { method: 'POST', body: JSON.stringify(b) }),
  xpResend: (id: string) => req(`/api/payroll/external/exports/${id}/resend`, { method: 'POST' }),
  xpPickupStatus: (): Promise<any> => req('/api/payroll/external/employees/pickup'),
  xpPickUp: (): Promise<any> => req('/api/payroll/external/employees/pickup', { method: 'POST', body: '{}' }),
  xpImportEmployees: (csv: string) => req('/api/payroll/external/employees/import', { method: 'POST', body: JSON.stringify({ csv }) }),
  xpLeaveTypes: (): Promise<any[]> => req('/api/payroll/external/leave-types'),
  xpSaveLeaveMaster: (code: string, balanceMaster: string) => req(`/api/payroll/external/leave-types/${code}`, { method: 'PUT', body: JSON.stringify({ balanceMaster }) }),
  xpImportLeave: (asAt: string, csv: string) => req('/api/payroll/external/leave-balances/import', { method: 'POST', body: JSON.stringify({ asAt, csv }) }),
  xpImports: (): Promise<any[]> => req('/api/payroll/external/imports'),
  payBackPay: (b: any, commit = false): Promise<any> => req(`/api/payroll/back-pay${commit ? '/commit' : ''}`, { method: 'POST', body: JSON.stringify(b) }),
  payAdjustments: (status?: string): Promise<any[]> => req(`/api/payroll/adjustments${status ? `?status=${status}` : ''}`),
  payCancelAdjustment: (id: string) => req(`/api/payroll/adjustments/${id}/cancel`, { method: 'POST' }),
  payCorrection: (b: any, post = false): Promise<any> => req(`/api/payroll/corrections${post ? '/post' : ''}`, { method: 'POST', body: JSON.stringify(b) }),
  payAccrual: (b: any, post = false): Promise<any> => req(`/api/payroll/accrual${post ? '/post' : ''}`, { method: 'POST', body: JSON.stringify(b) }),
  payJournals: (): Promise<any[]> => req('/api/payroll/journals'),
  pcCalendar: (g?: string): Promise<any[]> => req(`/api/payroll/calendar${g ? `?payGroupId=${g}` : ''}`),
  pcGenerate: (b: any) => req('/api/payroll/calendar/generate', { method: 'POST', body: JSON.stringify(b) }),
  pcLock: (b: any) => req('/api/payroll/calendar/lock', { method: 'POST', body: JSON.stringify(b) }),
  pcUnlock: (id: string, reason: string) => req(`/api/payroll/calendar/${id}/unlock`, { method: 'POST', body: JSON.stringify({ reason }) }),
  pcStatus: (q: Record<string, string>): Promise<any> => req(`/api/payroll/close/status?${new URLSearchParams(q).toString()}`),
  pcExceptions: (q: Record<string, string>): Promise<any> => req(`/api/payroll/close/exceptions?${new URLSearchParams(q).toString()}`),
  pcTotals: (q: Record<string, string>): Promise<any> => req(`/api/payroll/close/totals?${new URLSearchParams(q).toString()}`),
  pcParallel: (b: any): Promise<any> => req('/api/payroll/close/parallel', { method: 'POST', body: JSON.stringify(b) }),
  pcParallelRuns: (): Promise<any[]> => req('/api/payroll/close/parallel'),
  pcOutcome: (q: Record<string, string> = {}): Promise<any> => req(`/api/payroll/reports/integration-outcome?${new URLSearchParams(q).toString()}`),
  pcCorrections: (status?: string): Promise<any[]> => req(`/api/payroll/timesheet-corrections${status ? `?status=${status}` : ''}`),
  pcRequestCorrection: (b: any) => req('/api/payroll/timesheet-corrections', { method: 'POST', body: JSON.stringify(b) }),
  pcDecideCorrection: (id: string, b: any) => req(`/api/payroll/timesheet-corrections/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  aeSets: (): Promise<any[]> => req('/api/payroll/engine/rule-sets'),
  aeSetRules: (d: string): Promise<any[]> => req(`/api/payroll/engine/rule-sets/${d}`),
  aeCreateSet: (b: any) => req('/api/payroll/engine/rule-sets', { method: 'POST', body: JSON.stringify(b) }),
  aeEditRule: (d: string, b: any) => req(`/api/payroll/engine/rule-sets/${d}/rules`, { method: 'PUT', body: JSON.stringify(b) }),
  aeSubmitSet: (d: string, testEvidence: string) => req(`/api/payroll/engine/rule-sets/${d}/submit`, { method: 'POST', body: JSON.stringify({ testEvidence }) }),
  aeDecideSet: (d: string, b: any) => req(`/api/payroll/engine/rule-sets/${d}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  aeScenarios: (): Promise<any[]> => req('/api/payroll/engine/scenarios'),
  aeSaveScenario: (b: any) => req('/api/payroll/engine/scenarios', { method: 'POST', body: JSON.stringify(b) }),
  aeRunScenario: (id: string): Promise<any> => req(`/api/payroll/engine/scenarios/${id}/run`, { method: 'POST', body: '{}' }),
  aeRunAllScenarios: (): Promise<any> => req('/api/payroll/engine/scenarios/run-all', { method: 'POST', body: '{}' }),
  aeCustomRules: (): Promise<any[]> => req('/api/payroll/engine/custom-rules'),
  aeSaveCustomRule: (b: any) => req('/api/payroll/engine/custom-rules', { method: 'POST', body: JSON.stringify(b) }),
  aeDecideCustomRule: (id: string, action: string) => req(`/api/payroll/engine/custom-rules/${id}/decide`, { method: 'POST', body: JSON.stringify({ action }) }),
  aeRateSchedules: (): Promise<any[]> => req('/api/payroll/engine/pay-rate-schedules'),
  /* Is our award current? (WF-B1) */
  awardCurrency: (): Promise<any> => req('/api/payroll/award-currency'),
  awardCurrencyLoadShipped: (): Promise<any> => req('/api/payroll/award-currency/load-shipped', { method: 'POST' }),
  awardCurrencyPreview: (pack: any): Promise<any> => req('/api/payroll/award-currency/preview', { method: 'POST', body: JSON.stringify({ pack }) }),
  awardCurrencyLoad: (pack: any): Promise<any> => req('/api/payroll/award-currency/load', { method: 'POST', body: JSON.stringify({ pack }) }),
  awardCurrencyDecide: (id: string, dto: any): Promise<any> => req(`/api/payroll/award-currency/increases/${id}/decide`, { method: 'POST', body: JSON.stringify(dto) }),
  aeScheduleRates: (d: string): Promise<any[]> => req(`/api/payroll/engine/pay-rate-schedules/${d}`),
  aeCreateRateSchedule: (b: any) => req('/api/payroll/engine/pay-rate-schedules', { method: 'POST', body: JSON.stringify(b) }),
  aeApproveRateSchedule: (d: string) => req(`/api/payroll/engine/pay-rate-schedules/${d}/approve`, { method: 'POST', body: '{}' }),
  aeInstruments: (): Promise<any[]> => req('/api/payroll/engine/instruments'),
  aeEmployeeInstruments: (id: string): Promise<any[]> => req(`/api/payroll/engine/employees/${id}/instruments`),
  aeSaveEmployeeInstrument: (b: any) => req('/api/payroll/engine/employee-instruments', { method: 'POST', body: JSON.stringify(b) }),
  aeAllowances: (): Promise<any[]> => req('/api/payroll/engine/allowances'),
  aeSaveAllowance: (b: any) => req('/api/payroll/engine/allowances', { method: 'POST', body: JSON.stringify(b) }),
  aeAddEmployeeAllowance: (b: any) => req('/api/payroll/engine/employee-allowances', { method: 'POST', body: JSON.stringify(b) }),
  aeHigherDuties: (status?: string): Promise<any[]> => req(`/api/payroll/engine/higher-duties${status ? `?status=${status}` : ''}`),
  aeRequestHd: (b: any) => req('/api/payroll/engine/higher-duties', { method: 'POST', body: JSON.stringify(b) }),
  aeDecideHd: (id: string, b: any) => req(`/api/payroll/engine/higher-duties/${id}/decide`, { method: 'POST', body: JSON.stringify(b) }),
  aeWorkPattern: (id: string, b: any) => req(`/api/payroll/engine/employees/${id}/work-pattern`, { method: 'PUT', body: JSON.stringify(b) }),
  aeExpire: (asAt: string) => req('/api/payroll/engine/banks/expire', { method: 'POST', body: JSON.stringify({ asAt }) }),
  aePayout: (b: any) => req('/api/payroll/engine/banks/payout', { method: 'POST', body: JSON.stringify(b) }),
  aeClaims: (id: string): Promise<any[]> => req(`/api/payroll/engine/timesheets/${id}/claims`),
  aeAddClaim: (b: any) => req('/api/payroll/engine/claims', { method: 'POST', body: JSON.stringify(b) }),
  aeSetToil: (id: string, overtimeAsToil: boolean) => req(`/api/payroll/engine/timesheets/${id}/toil`, { method: 'PUT', body: JSON.stringify({ overtimeAsToil }) }),
  assetMovement: (q: Record<string, string>): Promise<any> => req(`/api/assets/reports/movement?${new URLSearchParams(q).toString()}`),
  assetDepByType: (q: Record<string, string>): Promise<any> => req(`/api/assets/reports/depreciation-by-type?${new URLSearchParams(q).toString()}`),
  assetForecast: (q: Record<string, string>): Promise<any> => req(`/api/assets/reports/depreciation-forecast?${new URLSearchParams(q).toString()}`),
  assetRegisterByClass: (q: Record<string, string>): Promise<any> => req(`/api/assets/reports/register-by-class?${new URLSearchParams(q).toString()}`),
  assetImport: (csv: string): Promise<any> => req('/api/assets/reports/import', { method: 'POST', body: JSON.stringify({ csv }) }),
  lslGet: (path: string): Promise<any> => req(`/api/people/leave/lsl/${path}`),
  lslPut: (path: string, b: any): Promise<any> => req(`/api/people/leave/lsl/${path}`, { method: 'PUT', body: JSON.stringify(b) }),
  lslPost: (path: string, b: any): Promise<any> => req(`/api/people/leave/lsl/${path}`, { method: 'POST', body: JSON.stringify(b) }),
  plantRecGet: (path: string, q: Record<string, string> = {}): Promise<any> => req(`/api/plant/records/${path}${Object.keys(q).length ? `?${new URLSearchParams(q).toString()}` : ''}`),
  plantRecPost: (path: string, b: any): Promise<any> => req(`/api/plant/records/${path}`, { method: 'POST', body: JSON.stringify(b) }),
  attractiveGet: (path: string, q: Record<string, string> = {}): Promise<any> => req(`/api/assets/attractive${path ? `/${path}` : ''}${Object.keys(q).length ? `?${new URLSearchParams(q).toString()}` : ''}`),
  attractivePost: (path: string, b: any): Promise<any> => req(`/api/assets/attractive${path ? `/${path}` : ''}`, { method: 'POST', body: JSON.stringify(b) }),
  rsGet: (path: string): Promise<any> => req(`/api/reports/schedules${path ? `/${path}` : ''}`),
  rsPost: (path: string, b: any = {}): Promise<any> => req(`/api/reports/schedules${path ? `/${path}` : ''}`, { method: 'POST', body: JSON.stringify(b) }),
  rsDelete: (id: string): Promise<any> => req(`/api/reports/schedules/${id}`, { method: 'DELETE' }),
  rgGet: (path: string, q: Record<string, string> = {}): Promise<any> => req(`/api/ranger/${path}${Object.keys(q).length ? `?${new URLSearchParams(q).toString()}` : ''}`),
  rgPost: (path: string, b: any = {}): Promise<any> => req(`/api/ranger/${path}`, { method: 'POST', body: JSON.stringify(b) }),
  rgDelete: (path: string): Promise<any> => req(`/api/ranger/${path}`, { method: 'DELETE' }),
  infxGet: (path: string, q: Record<string, string> = {}): Promise<any> => req(`/api/infringements/${path}${Object.keys(q).length ? `?${new URLSearchParams(q).toString()}` : ''}`),
  infxPost: (path: string, b: any = {}): Promise<any> => req(`/api/infringements/${path}`, { method: 'POST', body: JSON.stringify(b) }),
  ltfpFeeds: (id: string): Promise<any> => req(`/api/budget/ltfp/${id}/register-feeds`),
  ltfpApplyFeeds: (sid: string, b: any): Promise<any> => req(`/api/budget/ltfp/scenarios/${sid}/register-feeds`, { method: 'POST', body: JSON.stringify(b) }),
  ltfpOverride: (sid: string, b: any): Promise<any> => req(`/api/budget/ltfp/scenarios/${sid}/overrides`, { method: 'POST', body: JSON.stringify(b) }),
  plantLayoutSave: (b: any): Promise<any> => req('/api/plant/reports/register/layouts', { method: 'POST', body: JSON.stringify(b) }),
  plantLayoutDelete: (id: string): Promise<any> => req(`/api/plant/reports/register/layouts/${id}`, { method: 'DELETE' }),
  plantReport: (name: string, q: Record<string, string>): Promise<any> => req(`/api/plant/reports/${name}?${new URLSearchParams(q).toString()}`),
  jobFieldJobs: (): Promise<any[]> => req('/api/jobs/field/jobs'),
  jobFieldRecords: (id: string): Promise<any[]> => req(`/api/jobs/jobs/${id}/field-records`),
  jobAddFieldRecord: (id: string, b: any) => req(`/api/jobs/jobs/${id}/field-records`, { method: 'POST', body: JSON.stringify(b) }),
  jobCostBy: (q: Record<string, string>): Promise<any> => req(`/api/jobs/reports/cost-by?${new URLSearchParams(q).toString()}`),
  jobsForRequest: (id: string): Promise<any> => req(`/api/jobs/for-request/${id}`),
  jobFromRequest: (id: string, b: any = {}) => req(`/api/jobs/from-request/${id}`, { method: 'POST', body: JSON.stringify(b) }),
  storesTrialBalance: (asAt?: string): Promise<any> => req(`/api/stores/reports/trial-balance${asAt ? `?asAt=${asAt}` : ''}`),
  storesAccountRules: (): Promise<any[]> => req('/api/stores/account-rules'),
  storesSaveAccountRule: (b: any) => req('/api/stores/account-rules', { method: 'POST', body: JSON.stringify(b) }),
  payReport: (name: string, q: Record<string, string> = {}) => req(`/api/payroll/reports/${name}?${new URLSearchParams(q).toString()}`),
  apSummary: (): Promise<any> => req('/api/ap/summary'),
  apReconcile: (): Promise<any> => req('/api/ap/reconcile'),
  apCategories: (): Promise<any[]> => req('/api/ap/categories'),
  apAged: (): Promise<any> => req('/api/ap/aged'),
  apCreditors: (q?: string): Promise<any[]> => req(`/api/ap/creditors${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  apCreditor: (id: string): Promise<any> => req(`/api/ap/creditors/${id}`),
  apSaveCreditor: (dto: any) => req('/api/ap/creditors', { method: 'POST', body: JSON.stringify(dto) }),
  apBills: (creditorId?: string, status?: string): Promise<any[]> => req(`/api/ap/bills${creditorId || status ? `?${creditorId ? `creditorId=${creditorId}&` : ''}${status ? `status=${status}` : ''}` : ''}`),
  /** How many bills the same filters really match, and what is still owed across
   *  all of them rather than across the 500 the register shows. */
  apBillsCount: (creditorId?: string, status?: string): Promise<RegisterCount & { totalOutstanding: number }> => req(`/api/ap/bills/count${creditorId || status ? `?${creditorId ? `creditorId=${creditorId}&` : ''}${status ? `status=${status}` : ''}` : ''}`),
  apBill: (id: string): Promise<any> => req(`/api/ap/bills/${id}`),
  apCreateBill: (dto: any) => req('/api/ap/bills', { method: 'POST', body: JSON.stringify(dto) }),
  apCancelBill: (id: string) => req(`/api/ap/bills/${id}/cancel`, { method: 'POST' }),
  /* Build 56 (FIN-01): supplier credit notes, coded like the bill lines they credit. */
  apCreditBill: (id: string, b: { reason: string; date?: string; supplierRef?: string; lines: Array<{ lineId: string; amount: number }> }) => req(`/api/ap/bills/${id}/credit`, { method: 'POST', body: JSON.stringify(b) }),
  apBillCredits: (id: string): Promise<any[]> => req(`/api/ap/bills/${id}/credits`),
  apBillUrl: (id: string) => withToken(`${API_BASE}/api/ap/bills/${id}/print`),
  apPayment: (dto: any) => req('/api/ap/payments', { method: 'POST', body: JSON.stringify(dto) }),
  apRemittanceUrl: (id: string) => withToken(`${API_BASE}/api/ap/payments/${id}/remittance`),
  apRunPreview: (asAt?: string): Promise<any> => req(`/api/ap/payment-run/preview${asAt ? `?asAt=${asAt}` : ''}`),
  apRunExecute: (dto: any) => req('/api/ap/payment-run', { method: 'POST', body: JSON.stringify(dto) }),
  apAbaUrl: (runId: string) => withToken(`${API_BASE}/api/ap/payment-run/${runId}/aba`),

  /* ---- Water Billing ----
     A water business, measured rather than levied: schemes and their tariffs, the
     accounts and their meters, the readings a round or a smart-meter feed brings
     in, the billing run, the money, the consumption alerts, arrears and recovery,
     and the state's annual return. */
  waterDashboard: (): Promise<any> => req('/api/water/dashboard'),
  waterSettings: (): Promise<any> => req('/api/water/settings'),
  waterSaveSettings: (dto: any) => req('/api/water/settings', { method: 'POST', body: JSON.stringify(dto) }),
  /* The years and the income accounts, read through the water module rather than
     through /api/rates — a water officer should not need a rates permission to
     fill in a water tariff. */
  waterYears: (): Promise<any[]> => req('/api/water/financial-years'),
  waterRevenueAccounts: (): Promise<any[]> => req('/api/water/revenue-accounts'),
  waterSchemes: (): Promise<any[]> => req('/api/water/schemes'),
  waterSaveScheme: (dto: any) => req('/api/water/schemes', { method: 'POST', body: JSON.stringify(dto) }),
  waterTariffs: (financialYearId?: string): Promise<any[]> => req(`/api/water/tariffs${query({ financialYearId })}`),
  waterSaveTariff: (dto: any) => req('/api/water/tariffs', { method: 'POST', body: JSON.stringify(dto) }),
  /** F504. Refuses with everything still missing named at once. */
  waterConfirmTariff: (id: string) => req(`/api/water/tariffs/${id}/confirm`, { method: 'POST' }),
  waterAccounts: (o: { q?: string; schemeId?: string; status?: string; overdueOnly?: boolean } = {}): Promise<any[]> =>
    req(`/api/water/accounts${query(o as any)}`),
  /** How many accounts the same filters really match, and what they owe between
   *  them — the register shows 500, and a council's water debtors figure taken
   *  from those five hundred is a different and smaller number. */
  waterAccountsCount: (o: { schemeId?: string; status?: string } = {}): Promise<RegisterCount & { totalOwed: number; withBalance: number }> =>
    req(`/api/water/accounts/count${query(o as any)}`),
  waterAccount: (id: string): Promise<any> => req(`/api/water/accounts/${id}`),
  waterSaveAccount: (dto: any) => req('/api/water/accounts', { method: 'POST', body: JSON.stringify(dto) }),
  waterSaveMeter: (dto: any) => req('/api/water/meters', { method: 'POST', body: JSON.stringify(dto) }),
  /** A replacement, not an edit: the old meter takes a final reading and keeps its history. */
  waterReplaceMeter: (id: string, dto: any) => req(`/api/water/meters/${id}/replace`, { method: 'POST', body: JSON.stringify(dto) }),
  waterReadings: (o: { meterId?: string; accountId?: string; status?: string; batch?: string } = {}): Promise<any[]> =>
    req(`/api/water/readings${query(o as any)}`),
  waterAddReading: (dto: any) => req('/api/water/readings', { method: 'POST', body: JSON.stringify(dto) }),
  waterImportReadings: (dto: any) => req('/api/water/readings/import', { method: 'POST', body: JSON.stringify(dto) }),
  waterResolveReading: (id: string, dto: any) => req(`/api/water/readings/${id}/resolve`, { method: 'PATCH', body: JSON.stringify(dto) }),
  /** Computes the whole period and writes nothing, so the refusals are met before a quarter is raised. */
  waterBillPreview: (dto: any): Promise<any> => req('/api/water/bill-run/preview', { method: 'POST', body: JSON.stringify(dto) }),
  waterBillRun: (dto: any): Promise<any> => req('/api/water/bill-run', { method: 'POST', body: JSON.stringify(dto) }),
  waterPostRunToGl: (id: string) => req(`/api/water/bill-runs/${id}/post-gl`, { method: 'POST' }),
  waterRuns: (): Promise<any[]> => req('/api/water/bill-runs'),
  waterRun: (id: string): Promise<any> => req(`/api/water/bill-runs/${id}`),
  waterBills: (o: { accountId?: string; status?: string; overdueOnly?: boolean } = {}): Promise<any[]> =>
    req(`/api/water/bills${query(o as any)}`),
  waterBill: (id: string): Promise<any> => req(`/api/water/bills/${id}`),
  waterCancelBill: (id: string, dto: any) => req(`/api/water/bills/${id}/cancel`, { method: 'POST', body: JSON.stringify(dto) }),
  waterBillUrl: (id: string) => withToken(`${API_BASE}/api/water/bills/${id}/print`),
  waterTransaction: (dto: any) => req('/api/water/transactions', { method: 'POST', body: JSON.stringify(dto) }),
  waterAlerts: (): Promise<any[]> => req('/api/water/alerts'),
  waterRunAlerts: (sinceDays?: number) => req('/api/water/alerts/run', { method: 'POST', body: JSON.stringify({ sinceDays }) }),
  waterAged: (schemeId?: string): Promise<any> => req(`/api/water/aged${query({ schemeId })}`),
  waterRecoveryCandidates: (): Promise<any> => req('/api/water/recovery/candidates'),
  waterRecordRecovery: (dto: any) => req('/api/water/recovery', { method: 'POST', body: JSON.stringify(dto) }),
  waterDecideRecovery: (id: string, dto: any) => req(`/api/water/recovery/${id}/decide`, { method: 'PATCH', body: JSON.stringify(dto) }),
  /** The NSW Water Supply and Sewerage Performance Monitoring (SWIM) return. */
  waterSwimUrl: (financialYearId?: string) => withToken(`${API_BASE}/api/water/swim.csv${query({ financialYearId })}`),

  // ---- Job Costing ----
  jobDashboard: (): Promise<any> => req('/api/jobs/dashboard'),
  jobCodingRules: (): Promise<any[]> => req('/api/jobs/coding-rules'),
  jobSaveCodingRule: (b: any) => req('/api/jobs/coding-rules', { method: 'POST', body: JSON.stringify(b) }),
  jobRecurring: (): Promise<any[]> => req('/api/jobs/recurring'),
  jobSaveRecurring: (b: any) => req('/api/jobs/recurring', { method: 'POST', body: JSON.stringify(b) }),
  jobGenerateRecurring: (b: any = {}) => req('/api/jobs/recurring/generate', { method: 'POST', body: JSON.stringify(b) }),
  jobRecurringActive: (id: string, isActive: boolean) => req(`/api/jobs/recurring/${id}/active`, { method: 'POST', body: JSON.stringify({ isActive }) }),
  jobRecurringOccurrences: (id: string): Promise<any[]> => req(`/api/jobs/recurring/${id}/occurrences`),
  jobLabourPlant: (q: Record<string, string>): Promise<any> => req(`/api/jobs/reports/labour-plant?${new URLSearchParams(q).toString()}`),
  jobSettings: (): Promise<any> => req('/api/jobs/settings'),
  jobSaveSettings: (dto: any): Promise<any> => req('/api/jobs/settings', { method: 'POST', body: JSON.stringify(dto) }),
  /* The pickers come from the jobs controller rather than from finance or fees,
     because a council can run job costing with either of those switched off. */
  jobYears: (): Promise<any[]> => req('/api/jobs/financial-years'),
  jobAccounts: (): Promise<any[]> => req('/api/jobs/accounts'),
  jobCostCentres: (): Promise<any[]> => req('/api/jobs/cost-centres'),
  jobDebtors: (): Promise<any[]> => req('/api/jobs/debtors'),
  jobCodes: (kind?: string): Promise<any[]> => req(`/api/jobs/codes${query({ kind })}`),
  jobSaveCode: (dto: any) => req('/api/jobs/codes', { method: 'POST', body: JSON.stringify(dto) }),
  jobTypes: (): Promise<any[]> => req('/api/jobs/types'),
  jobSaveType: (dto: any) => req('/api/jobs/types', { method: 'POST', body: JSON.stringify(dto) }),
  /** The codes a job of this type may be coded to (F200). None on the type means every active code. */
  jobTypeCodes: (id: string): Promise<any[]> => req(`/api/jobs/types/${id}/codes`),
  jobList: (o: { q?: string; level?: string; status?: string; typeId?: string; parentId?: string;
                 customerId?: string; includeArchived?: boolean; privateWorksOnly?: boolean } = {}): Promise<any[]> =>
    req(`/api/jobs/list${query(o as any)}`),
  /** How many jobs the same filters really match. The register itself returns 500 in job-number order. */
  jobCount: (o: { level?: string; status?: string; typeId?: string; includeArchived?: boolean } = {}):
    Promise<RegisterCount & { jobs: number; workOrders: number; activities: number }> =>
    req(`/api/jobs/count${query(o as any)}`),
  /** The register with every row's budget position rolled up over its subtree (F217, F218). */
  jobPositions: (o: { level?: string; financialYearId?: string; flag?: string } = {}): Promise<any> =>
    req(`/api/jobs/positions${query(o as any)}`),
  jobArchiveCandidates: (): Promise<any> => req('/api/jobs/archive-candidates'),
  jobGet: (id: string): Promise<any> => req(`/api/jobs/${id}`),
  jobSave: (dto: any) => req('/api/jobs', { method: 'POST', body: JSON.stringify(dto) }),
  jobPosition: (id: string, financialYearId?: string): Promise<any> => req(`/api/jobs/${id}/position${query({ financialYearId })}`),
  jobCosts: (id: string, o: { from?: string; to?: string } = {}): Promise<any> => req(`/api/jobs/${id}/costs${query(o as any)}`),
  /** The drill-down (F220): every ledger line on the job and its subtree. */
  jobTransactions: (id: string, o: { from?: string; to?: string } = {}): Promise<any[]> =>
    req(`/api/jobs/${id}/transactions${query(o as any)}`),
  jobCopy: (id: string, dto: any) => req(`/api/jobs/${id}/copy`, { method: 'POST', body: JSON.stringify(dto) }),
  jobReparent: (id: string, dto: any) => req(`/api/jobs/${id}/parent`, { method: 'PATCH', body: JSON.stringify(dto) }),
  jobArchive: (id: string, dto: any) => req(`/api/jobs/${id}/archive`, { method: 'POST', body: JSON.stringify(dto) }),
  jobSaveBudget: (dto: any) => req('/api/jobs/budgets', { method: 'POST', body: JSON.stringify(dto) }),
  /** Computes the recovery and writes nothing, so the blockers are met before anybody is invoiced. */
  jobRecoveryPreview: (id: string, o: { marginPercent?: number; to?: string } = {}): Promise<any> =>
    req(`/api/jobs/${id}/recovery/preview${query(o as any)}`),
  jobRaiseRecovery: (id: string, dto: any) => req(`/api/jobs/${id}/recovery`, { method: 'POST', body: JSON.stringify(dto) }),
  jobCancelRecovery: (id: string, dto: any) => req(`/api/jobs/recoveries/${id}/cancel`, { method: 'POST', body: JSON.stringify(dto) }),
  jobSchedules: (o: { state?: string; financialYearId?: string } = {}): Promise<any[]> =>
    req(`/api/jobs/schedules/list${query(o as any)}`),
  jobSaveSchedule: (dto: any) => req('/api/jobs/schedules', { method: 'POST', body: JSON.stringify(dto) }),
  jobSchedule: (id: string): Promise<any> => req(`/api/jobs/schedules/${id}`),
  jobSaveActivity: (dto: any) => req('/api/jobs/schedule-activities', { method: 'POST', body: JSON.stringify(dto) }),
  /** Moves budget between activities, and refuses to raise the schedule's approved total (F210). */
  jobReallocate: (dto: any) => req('/api/jobs/reallocations', { method: 'POST', body: JSON.stringify(dto) }),
  jobClaimPreview: (id: string, o: { from?: string; to?: string } = {}): Promise<any> =>
    req(`/api/jobs/schedules/${id}/claim-preview${query(o as any)}`),
  jobClaims: (state?: string): Promise<any[]> => req(`/api/jobs/claims/list${query({ state })}`),
  jobSaveClaim: (dto: any) => req('/api/jobs/claims', { method: 'POST', body: JSON.stringify(dto) }),
  jobClaim: (id: string): Promise<any> => req(`/api/jobs/claims/${id}`),
  jobSubmitClaim: (id: string, dto: any) => req(`/api/jobs/claims/${id}/submit`, { method: 'POST', body: JSON.stringify(dto) }),
  jobCancelClaim: (id: string, dto: any) => req(`/api/jobs/claims/${id}/cancel`, { method: 'POST', body: JSON.stringify(dto) }),
  /** The file the agency asks for (F215). */
  jobClaimCsvUrl: (id: string) => withToken(`${API_BASE}/api/jobs/claims/${id}/claim.csv`),

  // ---- Plant and Fleet ----
  plantDashboard: (): Promise<any> => req('/api/plant/dashboard'),
  plantSettings: (): Promise<any> => req('/api/plant/settings'),
  plantSaveSettings: (dto: any): Promise<any> => req('/api/plant/settings', { method: 'POST', body: JSON.stringify(dto) }),
  plantGroups: (): Promise<any[]> => req('/api/plant/groups'),
  plantSaveGroup: (dto: any) => req('/api/plant/groups', { method: 'POST', body: JSON.stringify(dto) }),
  plantFtcCodes: (): Promise<any[]> => req('/api/plant/ftc-codes'),
  plantSaveFtcCode: (dto: any) => req('/api/plant/ftc-codes', { method: 'POST', body: JSON.stringify(dto) }),
  /** A new rate closes the open one the day before, so a lodged claim stays computed at its own rate. */
  plantSaveFtcRate: (dto: any) => req('/api/plant/ftc-rates', { method: 'POST', body: JSON.stringify(dto) }),
  plantList: (o: { q?: string; groupId?: string; status?: string; basis?: string; hiredOnly?: boolean } = {}): Promise<any[]> =>
    req(`/api/plant/list${query(o as any)}`),
  plantCount: (o: { groupId?: string; status?: string } = {}):
    Promise<RegisterCount & { hired: number; active: number; withoutAsset: number }> =>
    req(`/api/plant/count${query(o as any)}`),
  plantGet: (id: string): Promise<any> => req(`/api/plant/${id}`),
  plantSave: (dto: any) => req('/api/plant', { method: 'POST', body: JSON.stringify(dto) }),
  plantSaveRate: (dto: any) => req('/api/plant/rates', { method: 'POST', body: JSON.stringify(dto) }),
  /** Refuses a reading that goes backwards unless it is declared a correction or a replaced meter. */
  plantAddMeterReading: (dto: any) => req('/api/plant/meter-readings', { method: 'POST', body: JSON.stringify(dto) }),
  plantSaveTool: (dto: any) => req('/api/plant/tools', { method: 'POST', body: JSON.stringify(dto) }),
  plantAuditTools: (id: string, dto: any) => req(`/api/plant/${id}/tool-audit`, { method: 'POST', body: JSON.stringify(dto) }),
  plantSaveRegime: (dto: any) => req('/api/plant/regimes', { method: 'POST', body: JSON.stringify(dto) }),
  plantRecordService: (id: string, dto: any) => req(`/api/plant/regimes/${id}/service`, { method: 'POST', body: JSON.stringify(dto) }),
  /** What is due, by date or by meter, and what cannot be told because no service was recorded. */
  plantServiceDue: (o: { leadDays?: number; plantId?: string } = {}): Promise<any> =>
    req(`/api/plant/service-due${query(o as any)}`),
  plantLifetime: (id: string, o: { from?: string; to?: string } = {}): Promise<any> =>
    req(`/api/plant/${id}/lifetime${query(o as any)}`),
  plantFromPurchaseOrder: (lineId: string, b: any = {}) => req(`/api/plant/from-purchase-order/${lineId}`, { method: 'POST', body: JSON.stringify(b) }),
  plantTransactions: (id: string, q: Record<string, string> = {}): Promise<any> => req(`/api/plant/${id}/transactions?${new URLSearchParams(q).toString()}`),
  plantPerformance: (o: { from?: string; to?: string; groupId?: string } = {}): Promise<any[]> =>
    req(`/api/plant/performance${query(o as any)}`),
  /** The work list. Served by plant, not by the time module, which may be off. */
  plantTimesheets: (weeks?: number): Promise<any[]> => req(`/api/plant/timesheets${query({ weeks })}`),
  plantTimesheetCosts: (id: string): Promise<any> => req(`/api/plant/timesheets/${id}/costs`),
  plantSaveTimesheetCost: (dto: any) => req('/api/plant/timesheet-costs', { method: 'POST', body: JSON.stringify(dto) }),
  plantDeleteTimesheetCost: (id: string) => req(`/api/plant/timesheet-costs/${id}`, { method: 'DELETE' }),
  /** Computes both journals and writes nothing: the per-line refusals are met first. */
  plantRecoveryPreview: (id: string): Promise<any> => req(`/api/plant/timesheets/${id}/recovery-preview`),
  plantRecoverTimesheet: (id: string) => req(`/api/plant/timesheets/${id}/recover`, { method: 'POST' }),
  plantUsage: (o: { plantId?: string; jobId?: string; state?: string; from?: string; to?: string } = {}): Promise<any[]> =>
    req(`/api/plant/usage${query(o as any)}`),
  plantAddUsage: (dto: any) => req('/api/plant/usage', { method: 'POST', body: JSON.stringify(dto) }),
  plantPostUsage: (dto: any) => req('/api/plant/usage/post', { method: 'POST', body: JSON.stringify(dto) }),
  plantCancelUsage: (id: string, dto: any) => req(`/api/plant/usage/${id}/cancel`, { method: 'POST', body: JSON.stringify(dto) }),
  plantFuel: (o: { plantId?: string; from?: string; to?: string } = {}): Promise<any[]> =>
    req(`/api/plant/fuel${query(o as any)}`),
  plantAddFuel: (dto: any) => req('/api/plant/fuel', { method: 'POST', body: JSON.stringify(dto) }),
  /** Litres at the rate that applied on the day, with everything it could not value named. */
  plantFtcPreview: (from: string, to: string): Promise<any> => req(`/api/plant/ftc-preview${query({ from, to })}`),
  plantFtcClaims: (): Promise<any[]> => req('/api/plant/ftc-claims'),
  plantSaveFtcClaim: (dto: any) => req('/api/plant/ftc-claims', { method: 'POST', body: JSON.stringify(dto) }),
  plantLodgeFtcClaim: (id: string, dto: any) => req(`/api/plant/ftc-claims/${id}/lodge`, { method: 'POST', body: JSON.stringify(dto) }),
  plantFtcClaimCsvUrl: (id: string) => withToken(`${API_BASE}/api/plant/ftc-claims/${id}/claim.csv`),
  plantStartDecommission: (id: string, dto: any) => req(`/api/plant/${id}/decommission`, { method: 'POST', body: JSON.stringify(dto) }),
  plantReactivate: (id: string, dto: any) => req(`/api/plant/${id}/reactivate`, { method: 'POST', body: JSON.stringify(dto) }),
  plantCompleteTask: (id: string, dto: any) => req(`/api/plant/decommission-tasks/${id}/complete`, { method: 'POST', body: JSON.stringify(dto) }),
  plantRecordDisposal: (id: string, dto: any) => req(`/api/plant/${id}/disposal`, { method: 'POST', body: JSON.stringify(dto) }),
  plantAssetActions: (): Promise<any[]> => req('/api/plant/asset-actions'),
  plantMarkAssetActioned: (id: string, dto: any) => req(`/api/plant/disposals/${id}/asset-actioned`, { method: 'POST', body: JSON.stringify(dto) }),

  // ---- Stores and Inventory ----
  stkDashboard: (): Promise<any> => req('/api/stores/dashboard'),
  stkSettings: (): Promise<any> => req('/api/stores/settings'),
  stkSaveSettings: (dto: any): Promise<any> => req('/api/stores/settings', { method: 'POST', body: JSON.stringify(dto) }),
  stkAccounts: (): Promise<any[]> => req('/api/stores/accounts'),
  stkCreditors: (): Promise<any[]> => req('/api/stores/creditors'),
  stkPlant: (): Promise<any[]> => req('/api/stores/plant-list'),
  /* Served by stores, not by the job register: a storeman codes an issue and
     routinely holds no job costing permission. */
  stkJobs: (q?: string): Promise<any[]> => req(`/api/stores/jobs${query({ q })}`),
  stkUnits: (): Promise<any[]> => req('/api/stores/units'),
  stkSaveUnit: (dto: any) => req('/api/stores/units', { method: 'POST', body: JSON.stringify(dto) }),
  stkCategories: (): Promise<any[]> => req('/api/stores/categories'),
  stkSaveCategory: (dto: any) => req('/api/stores/categories', { method: 'POST', body: JSON.stringify(dto) }),
  stkLocations: (): Promise<any[]> => req('/api/stores/locations'),
  stkSaveLocation: (dto: any) => req('/api/stores/locations', { method: 'POST', body: JSON.stringify(dto) }),
  stkSaveConversion: (dto: any) => req('/api/stores/conversions', { method: 'POST', body: JSON.stringify(dto) }),
  stkItems: (o: { q?: string; categoryId?: string; locationId?: string; includeArchived?: boolean; lowOnly?: boolean; belowSafeOnly?: boolean } = {}): Promise<any[]> =>
    req(`/api/stores/items${query(o as any)}`),
  /* How many items the same filters really match, and what the whole store is
     carried at, so a capped grid can say what it is a window onto. */
  stkItemsCount: (o: { categoryId?: string; includeArchived?: boolean } = {}):
  Promise<{ total: number; archived: number; totalValue: number; totalUnits: number; cap: number }> =>
    req(`/api/stores/items/count${query(o as any)}`),
  stkItem: (id: string): Promise<any> => req(`/api/stores/items/${id}`),
  stkSaveItem: (dto: any) => req('/api/stores/items', { method: 'POST', body: JSON.stringify(dto) }),
  /** F252: the item beside it in a different size, without retyping the bins. */
  stkCopyItem: (id: string, dto: any) => req(`/api/stores/items/${id}/copy`, { method: 'POST', body: JSON.stringify(dto) }),
  stkArchiveItem: (id: string, dto: any) => req(`/api/stores/items/${id}/archive`, { method: 'POST', body: JSON.stringify(dto) }),
  stkSaveItemLocation: (dto: any) => req('/api/stores/item-locations', { method: 'POST', body: JSON.stringify(dto) }),
  stkReceipts: (o: { state?: string; locationId?: string } = {}): Promise<any[]> => req(`/api/stores/receipts${query(o as any)}`),
  stkReceipt: (id: string): Promise<any> => req(`/api/stores/receipts/${id}`),
  stkSaveReceipt: (dto: any) => req('/api/stores/receipts', { method: 'POST', body: JSON.stringify(dto) }),
  stkSaveReceiptLine: (dto: any) => req('/api/stores/receipt-lines', { method: 'POST', body: JSON.stringify(dto) }),
  stkDeleteReceiptLine: (id: string) => req(`/api/stores/receipt-lines/${id}`, { method: 'DELETE' }),
  stkPostReceipt: (id: string, dto: any = {}) => req(`/api/stores/receipts/${id}/post`, { method: 'POST', body: JSON.stringify(dto) }),
  stkIssues: (o: { state?: string; locationId?: string; jobId?: string; heldOnly?: boolean } = {}): Promise<any[]> =>
    req(`/api/stores/issues${query(o as any)}`),
  /** F259: taken but never signed for, which is the list that gets chased. */
  stkHeldIssues: (): Promise<any> => req('/api/stores/issues/held'),
  stkIssue: (id: string): Promise<any> => req(`/api/stores/issues/${id}`),
  stkSaveIssue: (dto: any) => req('/api/stores/issues', { method: 'POST', body: JSON.stringify(dto) }),
  stkSaveIssueLine: (dto: any) => req('/api/stores/issue-lines', { method: 'POST', body: JSON.stringify(dto) }),
  stkDeleteIssueLine: (id: string) => req(`/api/stores/issue-lines/${id}`, { method: 'DELETE' }),
  stkPostIssue: (id: string, dto: any = {}) => req(`/api/stores/issues/${id}/post`, { method: 'POST', body: JSON.stringify(dto) }),
  stkCancelIssue: (id: string, dto: any) => req(`/api/stores/issues/${id}/cancel`, { method: 'POST', body: JSON.stringify(dto) }),
  stkReleaseHold: (id: string, dto: any = {}) => req(`/api/stores/issues/${id}/release-hold`, { method: 'POST', body: JSON.stringify(dto) }),
  stkReverseIssue: (id: string, dto: any) => req(`/api/stores/issues/${id}/reverse`, { method: 'POST', body: JSON.stringify(dto) }),
  stkStocktakes: (state?: string): Promise<any[]> => req(`/api/stores/stocktakes${query({ state })}`),
  stkStocktake: (id: string): Promise<any> => req(`/api/stores/stocktakes/${id}`),
  stkCreateStocktake: (dto: any) => req('/api/stores/stocktakes', { method: 'POST', body: JSON.stringify(dto) }),
  /* Named stkCountLine rather than stkRecordCount deliberately: anything
     ending in "Count(" reads to the register-sizing scan as a count endpoint,
     and this one records a counted quantity on a stocktake line. */
  stkCountLine: (dto: any) => req('/api/stores/stocktake-counts', { method: 'POST', body: JSON.stringify(dto) }),
  stkPostStocktake: (id: string, dto: any = {}) => req(`/api/stores/stocktakes/${id}/post`, { method: 'POST', body: JSON.stringify(dto) }),
  /** The sheet a store is counted on, because counting happens in the aisles. */
  stkStocktakeCsvUrl: (id: string) => withToken(`${API_BASE}/api/stores/stocktakes/${id}/sheet.csv`),
  stkTransfers: (o: { itemId?: string; from?: string; to?: string } = {}): Promise<any[]> => req(`/api/stores/transfers${query(o as any)}`),
  stkTransfer: (dto: any) => req('/api/stores/transfers', { method: 'POST', body: JSON.stringify(dto) }),
  stkFuelImports: (): Promise<any[]> => req('/api/stores/fuel-imports'),
  stkFuelFeed: (): Promise<any> => req('/api/stores/fuel-feed'),
  stkSaveFuelFeed: (dto: any) => req('/api/stores/fuel-feed', { method: 'POST', body: JSON.stringify(dto) }),
  stkFuelFeedPickUp: (): Promise<any> => req('/api/stores/fuel-feed/pick-up', { method: 'POST', body: '{}' }),
  stkFuelImport: (id: string): Promise<any> => req(`/api/stores/fuel-imports/${id}`),
  stkValidateFuelImport: (dto: any) => req('/api/stores/fuel-imports/validate', { method: 'POST', body: JSON.stringify(dto) }),
  stkResolveFuelRow: (id: string, dto: any) => req(`/api/stores/fuel-import-rows/${id}/resolve`, { method: 'POST', body: JSON.stringify(dto) }),
  stkPostFuelImport: (id: string, dto: any = {}) => req(`/api/stores/fuel-imports/${id}/post`, { method: 'POST', body: JSON.stringify(dto) }),
  stkFleetExportCsvUrl: (o: { from?: string; to?: string } = {}) => withToken(`${API_BASE}/api/stores/fleet-export.csv${query(o as any)}`),
  /** F263: the three figures that have to agree, and both differences named. */
  stkValuation: (o: { locationId?: string; categoryId?: string } = {}): Promise<any> => req(`/api/stores/valuation${query(o as any)}`),
  stkValuationCsvUrl: () => withToken(`${API_BASE}/api/stores/valuation.csv`),
  stkCostFile: (o: { from?: string; to?: string } = {}): Promise<any> => req(`/api/stores/cost-file${query(o as any)}`),
  stkRecordInvoicedCost: (dto: any) => req('/api/stores/cost-file/invoiced', { method: 'POST', body: JSON.stringify(dto) }),
  stkRevalue: (dto: any) => req('/api/stores/revalue', { method: 'POST', body: JSON.stringify(dto) }),
  stkMovements: (o: { itemId?: string; locationId?: string; jobId?: string; kind?: string; from?: string; to?: string } = {}): Promise<any[]> =>
    req(`/api/stores/movements${query(o as any)}`),
  stkReorder: (): Promise<any> => req('/api/stores/reorder'),

  // ---- Contract Management ----
  conDashboard: (): Promise<any> => req('/api/contracts/dashboard'),
  conSettings: (): Promise<any> => req('/api/contracts/settings'),
  conSaveSettings: (dto: any): Promise<any> => req('/api/contracts/settings', { method: 'POST', body: JSON.stringify(dto) }),
  /* The pickers are served by the contracts module rather than by finance, jobs
     or grants: a contract officer routinely holds none of those permissions. */
  conCreditors: (): Promise<any[]> => req('/api/contracts/creditors'),
  conJobs: (): Promise<any[]> => req('/api/contracts/jobs'),
  conGrants: (): Promise<any[]> => req('/api/contracts/grants'),
  conTenders: (): Promise<any[]> => req('/api/contracts/tenders'),
  conOwners: (): Promise<any[]> => req('/api/contracts/owners'),
  /** Who the signed-in officer is as an employee, so a variation routes up their line. */
  conMe: (): Promise<any> => req('/api/contracts/me'),
  conTypes: (): Promise<any[]> => req('/api/contracts/types'),
  conType: (id: string): Promise<any> => req(`/api/contracts/types/${id}`),
  conSaveType: (dto: any) => req('/api/contracts/types', { method: 'POST', body: JSON.stringify(dto) }),
  conSaveTypeChecklistItem: (dto: any) => req('/api/contracts/type-checklist', { method: 'POST', body: JSON.stringify(dto) }),
  conDeleteTypeChecklistItem: (id: string) => req(`/api/contracts/type-checklist/${id}`, { method: 'DELETE' }),
  conRequirements: (): Promise<any[]> => req('/api/contracts/requirements'),
  conSaveRequirement: (dto: any) => req('/api/contracts/requirements', { method: 'POST', body: JSON.stringify(dto) }),
  conList: (o: { q?: string; status?: string; procurementStatus?: string; typeId?: string; ownerUserId?: string;
                 creditorId?: string; expiringDays?: number; mine?: boolean; includeClosed?: boolean } = {}): Promise<any[]> =>
    req(`/api/contracts/list${query(o as any)}`),
  /* How many contracts the same filters really match, and what they come to. */
  conCount: (o: { status?: string; typeId?: string; includeClosed?: boolean } = {}):
  Promise<{ total: number; totalValue: number; active: number; closed: number; cap: number }> =>
    req(`/api/contracts/count${query(o as any)}`),
  conRegisterCsvUrl: (includeClosed?: boolean) =>
    withToken(`${API_BASE}/api/contracts/register.csv${query({ includeClosed })}`),
  conSave: (dto: any) => req('/api/contracts/save', { method: 'POST', body: JSON.stringify(dto) }),
  conGet: (id: string): Promise<any> => req(`/api/contracts/record/${id}`),
  conFinancials: (id: string): Promise<any> => req(`/api/contracts/record/${id}/financials`),
  /** F: warn a purchasing officer when an order would take the contract over its value. */
  conOrderCheck: (id: string, amount: number): Promise<any> =>
    req(`/api/contracts/record/${id}/order-check${query({ amount })}`),
  /** The contract summary document: every field, the financials, the variations, the log and the trail. */
  conSummaryUrl: (id: string, asPdf = true) =>
    withToken(`${API_BASE}/api/contracts/record/${id}/print${asPdf ? '?format=pdf' : ''}`),
  conApplyChecklist: (id: string) => req(`/api/contracts/record/${id}/apply-checklist`, { method: 'POST' }),
  conClose: (id: string, dto: any = {}) => req(`/api/contracts/record/${id}/close`, { method: 'POST', body: JSON.stringify(dto) }),
  conNotifyRecords: (id: string) => req(`/api/contracts/record/${id}/notify-records`, { method: 'POST' }),
  conSaveChecklistItem: (dto: any) => req('/api/contracts/checklist', { method: 'POST', body: JSON.stringify(dto) }),
  conSaveMilestone: (dto: any) => req('/api/contracts/milestones', { method: 'POST', body: JSON.stringify(dto) }),
  conDecideMilestone: (id: string, dto: any) => req(`/api/contracts/milestones/${id}/decide`, { method: 'POST', body: JSON.stringify(dto) }),
  conClaimMilestone: (id: string, dto: any = {}) => req(`/api/contracts/milestones/${id}/claim`, { method: 'POST', body: JSON.stringify(dto) }),
  conSaveVariation: (dto: any) => req('/api/contracts/variations', { method: 'POST', body: JSON.stringify(dto) }),
  conSubmitVariation: (id: string, dto: any = {}) => req(`/api/contracts/variations/${id}/submit`, { method: 'POST', body: JSON.stringify(dto) }),
  conWithdrawVariation: (id: string, dto: any) => req(`/api/contracts/variations/${id}/withdraw`, { method: 'POST', body: JSON.stringify(dto) }),
  conSecurities: (withinDays?: number): Promise<any> => req(`/api/contracts/securities${query({ withinDays })}`),
  conSaveSecurity: (dto: any) => req('/api/contracts/securities-save', { method: 'POST', body: JSON.stringify(dto) }),
  conReleaseSecurity: (id: string, dto: any = {}) => req(`/api/contracts/securities/${id}/release`, { method: 'POST', body: JSON.stringify(dto) }),
  conSaveCommunication: (dto: any) => req('/api/contracts/communications', { method: 'POST', body: JSON.stringify(dto) }),
  conResolveCommunication: (id: string, dto: any) => req(`/api/contracts/communications/${id}/resolve`, { method: 'POST', body: JSON.stringify(dto) }),
  conCompliance: (problemsOnly?: boolean): Promise<any> => req(`/api/contracts/compliance${query({ problemsOnly })}`),
  conComplianceFor: (creditorId: string, o: { category?: string; contractId?: string } = {}): Promise<any> =>
    req(`/api/contracts/compliance/${creditorId}${query(o as any)}`),
  /** May this contractor be engaged or paid? Asked before an order is raised. */
  conEngagementCheck: (creditorId: string, o: { category?: string; contractId?: string } = {}): Promise<any> =>
    req(`/api/contracts/engagement-check/${creditorId}${query(o as any)}`),
  conSaveComplianceDoc: (dto: any) => req('/api/contracts/compliance-docs', { method: 'POST', body: JSON.stringify(dto) }),
  conPerformance: (o: { creditorId?: string; contractId?: string } = {}): Promise<any[]> =>
    req(`/api/contracts/performance${query(o as any)}`),
  conPerformanceSummary: (): Promise<any[]> => req('/api/contracts/performance/summary'),
  conSavePerformance: (dto: any) => req('/api/contracts/performance', { method: 'POST', body: JSON.stringify(dto) }),
  conLessons: (o: { contractTypeId?: string; category?: string; q?: string } = {}): Promise<any[]> =>
    req(`/api/contracts/lessons${query(o as any)}`),
  conSaveLesson: (dto: any) => req('/api/contracts/lessons', { method: 'POST', body: JSON.stringify(dto) }),

  // ---- Registers: the cemetery, leases and licences, legal documents ----
  regSettings: (): Promise<any> => req('/api/registers/settings'),
  regSaveSettings: (dto: any) => req('/api/registers/settings', { method: 'POST', body: JSON.stringify(dto) }),
  regSearch: (q: string): Promise<any> => req(`/api/registers/search${query({ q })}`),
  regPickCustomers: (q?: string): Promise<any[]> => req(`/api/registers/pick/customers${query({ q })}`),
  regPickDebtors: (): Promise<any[]> => req('/api/registers/pick/debtors'),
  regPickProperties: (q?: string): Promise<any[]> => req(`/api/registers/pick/properties${query({ q })}`),
  regPickAccounts: (): Promise<any[]> => req('/api/registers/pick/accounts'),
  regPickCreditors: (): Promise<any[]> => req('/api/registers/pick/creditors'),
  regPickContracts: (): Promise<any[]> => req('/api/registers/pick/contracts'),
  regPickLeases: (): Promise<any[]> => req('/api/registers/pick/leases'),
  regPickPlots: (q?: string): Promise<any[]> => req(`/api/registers/pick/plots${query({ q })}`),

  // The cemetery
  regCemeteryDashboard: (): Promise<any> => req('/api/registers/cemetery/dashboard'),
  regCemeteries: (): Promise<any[]> => req('/api/registers/cemeteries'),
  regSaveCemetery: (dto: any) => req('/api/registers/cemeteries', { method: 'POST', body: JSON.stringify(dto) }),
  regSections: (cemeteryId?: string): Promise<any[]> => req(`/api/registers/sections${query({ cemeteryId })}`),
  regSaveSection: (dto: any) => req('/api/registers/sections', { method: 'POST', body: JSON.stringify(dto) }),
  regPlots: (o: { cemeteryId?: string; sectionId?: string; status?: string; plotType?: string; search?: string } = {}): Promise<any[]> =>
    req(`/api/registers/plots${query(o as any)}`),
  /* How many plots the same filters really match. The register answers at most
     five hundred in section, row and number order, and an availability figure
     taken from those five hundred is an availability figure for part of a
     cemetery. */
  regPlotTally: (o: { cemeteryId?: string; sectionId?: string; status?: string; plotType?: string; search?: string } = {}): Promise<RegisterCount> =>
    req(`/api/registers/plots/count${query(o as any)}`),
  regPlotMap: (cemeteryId?: string): Promise<any[]> => req(`/api/registers/plots/map${query({ cemeteryId })}`),
  regPlot: (id: string): Promise<any> => req(`/api/registers/plot/${id}`),
  regPlotPrintUrl: (id: string, asPdf = true) =>
    `/api/registers/plot/${id}/print${asPdf ? '?format=pdf' : ''}`,
  regSavePlot: (dto: any) => req('/api/registers/plots', { method: 'POST', body: JSON.stringify(dto) }),
  regCreatePlotRange: (dto: any) => req('/api/registers/plot-range', { method: 'POST', body: JSON.stringify(dto) }),

  regRights: (o: { cemeteryId?: string; state?: string; holderCustomerId?: string; search?: string; noticeDays?: number } = {}): Promise<any[]> =>
    req(`/api/registers/rights${query(o as any)}`),
  regRightTally: (o: { cemeteryId?: string; state?: string; holderCustomerId?: string; search?: string } = {}): Promise<RegisterCount> =>
    req(`/api/registers/rights/count${query(o as any)}`),
  regSaveRight: (dto: any) => req('/api/registers/rights', { method: 'POST', body: JSON.stringify(dto) }),
  regTransferRight: (id: string, dto: any) => req(`/api/registers/right/${id}/transfer`, { method: 'POST', body: JSON.stringify(dto) }),
  regSurrenderRight: (id: string, dto: any) => req(`/api/registers/right/${id}/surrender`, { method: 'POST', body: JSON.stringify(dto) }),
  regInvoiceRight: (id: string) => req(`/api/registers/right/${id}/invoice`, { method: 'POST' }),

  regInterments: (o: { cemeteryId?: string; search?: string; from?: string; to?: string; kind?: string } = {}): Promise<any[]> =>
    req(`/api/registers/interments${query(o as any)}`),
  regIntermentTally: (o: { cemeteryId?: string; search?: string; from?: string; to?: string; kind?: string } = {}): Promise<RegisterCount> =>
    req(`/api/registers/interments/count${query(o as any)}`),
  regIntermentCsvUrl: (cemeteryId?: string) => `/api/registers/interments/export${query({ cemeteryId })}`,
  regInterment: (id: string): Promise<any> => req(`/api/registers/interment/${id}`),
  regSaveInterment: (dto: any) => req('/api/registers/interments', { method: 'POST', body: JSON.stringify(dto) }),
  regRecordCause: (id: string, dto: any) => req(`/api/registers/interment/${id}/cause`, { method: 'POST', body: JSON.stringify(dto) }),
  regExhume: (id: string, dto: any) => req(`/api/registers/interment/${id}/exhumation`, { method: 'POST', body: JSON.stringify(dto) }),
  regInvoiceInterment: (id: string) => req(`/api/registers/interment/${id}/invoice`, { method: 'POST' }),

  regMemorials: (o: { cemeteryId?: string; plotId?: string; inspectionDue?: boolean } = {}): Promise<any[]> =>
    req(`/api/registers/memorials${query(o as any)}`),
  regSaveMemorial: (dto: any) => req('/api/registers/memorials', { method: 'POST', body: JSON.stringify(dto) }),
  regApproveMemorial: (id: string) => req(`/api/registers/memorial/${id}/approve`, { method: 'POST' }),

  // Leases and licences
  regLeaseDashboard: (): Promise<any> => req('/api/registers/leases/dashboard'),
  /** `view` is one of the dashboard's own named views: ending, optionsDue,
   *  obligations, arrears, reviewsDue. The SERVER owns what each one means, so
   *  the list a tile opens is defined by the predicate that produced its count
   *  and the two cannot drift apart. */
  regLeases: (o: { state?: string; kind?: string; lesseeCustomerId?: string; search?: string; noticeDays?: number; view?: string } = {}): Promise<any[]> =>
    req(`/api/registers/leases${query(o as any)}`),
  regLeaseTally: (o: { state?: string; kind?: string; lesseeCustomerId?: string; search?: string; view?: string } = {}): Promise<RegisterCount> =>
    req(`/api/registers/leases/count${query(o as any)}`),
  regLeaseCsvUrl: () => '/api/registers/leases/export',
  regDueCharges: (asAt?: string): Promise<any[]> => req(`/api/registers/leases/due${query({ asAt })}`),
  regLease: (id: string): Promise<any> => req(`/api/registers/lease/${id}`),
  regLeasePrintUrl: (id: string, asPdf = true) =>
    `/api/registers/lease/${id}/print${asPdf ? '?format=pdf' : ''}`,
  regCommunityLand: (id: string): Promise<any> => req(`/api/registers/lease/${id}/community-land`),
  regSaveLease: (dto: any) => req('/api/registers/leases', { method: 'POST', body: JSON.stringify(dto) }),
  regActivateLease: (id: string, dto: any = {}) => req(`/api/registers/lease/${id}/activate`, { method: 'POST', body: JSON.stringify(dto) }),
  regTerminateLease: (id: string, dto: any) => req(`/api/registers/lease/${id}/terminate`, { method: 'POST', body: JSON.stringify(dto) }),
  regSaveOption: (dto: any) => req('/api/registers/lease-options', { method: 'POST', body: JSON.stringify(dto) }),
  regDecideOption: (id: string, dto: any) => req(`/api/registers/lease-option/${id}/decide`, { method: 'POST', body: JSON.stringify(dto) }),
  regSaveCharge: (dto: any) => req('/api/registers/lease-charges', { method: 'POST', body: JSON.stringify(dto) }),
  regGenerateInvoices: (dto: any = {}) => req('/api/registers/leases/generate-invoices', { method: 'POST', body: JSON.stringify(dto) }),
  regPreviewReview: (dto: any): Promise<any> => req('/api/registers/lease-review/preview', { method: 'POST', body: JSON.stringify(dto) }),
  regApplyReview: (dto: any) => req('/api/registers/lease-review/apply', { method: 'POST', body: JSON.stringify(dto) }),
  regSaveObligation: (dto: any) => req('/api/registers/lease-obligations', { method: 'POST', body: JSON.stringify(dto) }),
  regSatisfyObligation: (id: string, dto: any) => req(`/api/registers/lease-obligation/${id}/satisfy`, { method: 'POST', body: JSON.stringify(dto) }),

  // Legal documents, behind registers.legal
  regLegalDashboard: (): Promise<any> => req('/api/registers/legal/dashboard'),
  /** `view`: actionsDue, expiring, originalsUnlocated, archiveQueue,
   *  laterVersions, confidential. Defined on the server, as for leases. */
  regLegal: (o: { category?: string; state?: string; currentOnly?: boolean; search?: string; noticeDays?: number; view?: string } = {}): Promise<any[]> =>
    req(`/api/registers/legal${query(o as any)}`),
  regLegalTally: (o: { category?: string; state?: string; currentOnly?: boolean; search?: string; view?: string } = {}): Promise<RegisterCount> =>
    req(`/api/registers/legal/count${query(o as any)}`),
  regLegalCsvUrl: () => '/api/registers/legal/export',
  regArchiveQueue: (): Promise<any[]> => req('/api/registers/legal/archive-queue'),
  regLegalDoc: (id: string): Promise<any> => req(`/api/registers/legal/document/${id}`),
  regSaveLegal: (dto: any) => req('/api/registers/legal', { method: 'POST', body: JSON.stringify(dto) }),
  regSupersedeLegal: (id: string, dto: any) => req(`/api/registers/legal/document/${id}/supersede`, { method: 'POST', body: JSON.stringify(dto) }),
  regMarkArchiveReady: (id: string, dto: any = {}) => req(`/api/registers/legal/document/${id}/archive-ready`, { method: 'POST', body: JSON.stringify(dto) }),
  regNotifyRecords: () => req('/api/registers/legal/notify-records', { method: 'POST' }),

  // ---- Fixed Assets ----
  astSummary: (): Promise<any> => req('/api/assets/summary'),
  astReconcile: (): Promise<any> => req('/api/assets/reconcile'),
  astSs7: (): Promise<any> => req('/api/assets/special-schedule-7'),
  astClasses: (): Promise<any[]> => req('/api/assets/classes'),
  astSaveClass: (dto: any) => req('/api/assets/classes', { method: 'POST', body: JSON.stringify(dto) }),
  astList: (q?: string, classId?: string, status?: string): Promise<any[]> => req(`/api/assets/list${q || classId || status ? `?${q ? `q=${encodeURIComponent(q)}&` : ''}${classId ? `classId=${classId}&` : ''}${status ? `status=${status}` : ''}` : ''}`),
  /* How many assets the same filters really match, and what they are carried at
     across all of them. The register returns 500 in asset-number order, and a
     carrying total taken from those five hundred reconciles to nothing. */
  astListCount: (q?: string, classId?: string, status?: string): Promise<RegisterCount & { totalCarrying: number }> => req(`/api/assets/list/count${q || classId || status ? `?${q ? `q=${encodeURIComponent(q)}&` : ''}${classId ? `classId=${classId}&` : ''}${status ? `status=${status}` : ''}` : ''}`),
  astAsset: (id: string): Promise<any> => req(`/api/assets/${id}`),
  astSaveAsset: (dto: any) => req('/api/assets', { method: 'POST', body: JSON.stringify(dto) }),
  astRevalue: (id: string, dto: any) => req(`/api/assets/${id}/revalue`, { method: 'POST', body: JSON.stringify(dto) }),
  astDispose: (id: string, dto: any) => req(`/api/assets/${id}/dispose`, { method: 'POST', body: JSON.stringify(dto) }),
  astSaveComponent: (id: string, dto: any) => req(`/api/assets/${id}/components`, { method: 'POST', body: JSON.stringify(dto) }),
  astDeleteComponent: (cid: string) => req(`/api/assets/components/${cid}`, { method: 'DELETE' }),
  astDepreciationRun: (dto: any): Promise<any> => req('/api/assets/depreciation-run', { method: 'POST', body: JSON.stringify(dto) }),
  astUpdateCondition: (id: string, dto: any) => req(`/api/assets/${id}/condition`, { method: 'POST', body: JSON.stringify(dto) }),
  // strategic asset management
  astRenewalForecast: (horizon = 10): Promise<any> => req(`/api/assets/renewal-forecast?horizon=${horizon}`),
  astMapPoints: (classId?: string): Promise<any[]> => req(`/api/assets/map-points${classId ? `?classId=${encodeURIComponent(classId)}` : ''}`),
  astFeedImports: (): Promise<any[]> => req('/api/assets/asset-vision/imports'),
  astFeedImport: (id: string): Promise<any> => req(`/api/assets/asset-vision/imports/${id}`),
  astFeedLifecycle: (dto: any): Promise<any> => req('/api/assets/asset-vision/lifecycle', { method: 'POST', body: JSON.stringify(dto) }),
  astFeedForecast: (dto: any): Promise<any> => req('/api/assets/asset-vision/forecast', { method: 'POST', body: JSON.stringify(dto) }),
  astCombinedForecast: (horizon = 10): Promise<any> => req(`/api/assets/combined-forecast?horizon=${horizon}`),
  astSetExternalRef: (id: string, externalRef: string) => req(`/api/assets/${id}/external-ref`, { method: 'POST', body: JSON.stringify({ externalRef }) }),
  astWorks: (q: { status?: string; workType?: string; year?: string; assetId?: string } = {}): Promise<any[]> => { const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); }); const s = p.toString(); return req(`/api/assets/works${s ? `?${s}` : ''}`); },
  astWorksSummary: (): Promise<any> => req('/api/assets/works-summary'),
  astSaveWork: (dto: any) => req('/api/assets/works', { method: 'POST', body: JSON.stringify(dto) }),
  astRemoveWork: (id: string) => req(`/api/assets/works/${id}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  astServiceLevels: (classId?: string): Promise<any[]> => req(`/api/assets/service-levels${classId ? `?classId=${classId}` : ''}`),
  astSaveServiceLevel: (dto: any) => req('/api/assets/service-levels', { method: 'POST', body: JSON.stringify(dto) }),
  astRemoveServiceLevel: (id: string) => req(`/api/assets/service-levels/${id}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  astPlans: (): Promise<any[]> => req('/api/assets/plans'),
  astSavePlan: (dto: any) => req('/api/assets/plans', { method: 'POST', body: JSON.stringify(dto) }),
  astAddAssessment: (id: string, dto: any) => req(`/api/assets/${id}/assessments`, { method: 'POST', body: JSON.stringify(dto) }),
  astRemoveAssessment: (aid: string) => req(`/api/assets/assessments/${aid}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  astUpdateStrategic: (id: string, dto: any) => req(`/api/assets/${id}/strategic`, { method: 'POST', body: JSON.stringify(dto) }),
  // SAM phase 2: deterioration, work orders, WIP, impairment, custom fields
  astDeterioration: (horizon = 10): Promise<any> => req(`/api/assets/deterioration-forecast?horizon=${horizon}`),
  astDetModels: (): Promise<any[]> => req('/api/assets/deterioration-models'),
  astSaveDetModel: (dto: any) => req('/api/assets/deterioration-models', { method: 'POST', body: JSON.stringify(dto) }),
  astWorkOrders: (q: { status?: string; woType?: string; assetId?: string } = {}): Promise<any[]> => { const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); }); const s = p.toString(); return req(`/api/assets/work-orders${s ? `?${s}` : ''}`); },
  astWorkOrderSummary: (): Promise<any> => req('/api/assets/work-order-summary'),
  astSaveWorkOrder: (dto: any) => req('/api/assets/work-orders', { method: 'POST', body: JSON.stringify(dto) }),
  astRemoveWorkOrder: (id: string) => req(`/api/assets/work-orders/${id}/remove`, { method: 'POST', body: JSON.stringify({}) }),
  astWip: (): Promise<any[]> => req('/api/assets/wip'),
  astCreateWip: (dto: any) => req('/api/assets/wip', { method: 'POST', body: JSON.stringify(dto) }),
  astAddWipCost: (id: string, dto: any) => req(`/api/assets/${id}/wip-cost`, { method: 'POST', body: JSON.stringify(dto) }),
  astCapitalise: (id: string, dto: any) => req(`/api/assets/${id}/capitalise`, { method: 'POST', body: JSON.stringify(dto) }),
  astImpair: (id: string, dto: any) => req(`/api/assets/${id}/impair`, { method: 'POST', body: JSON.stringify(dto) }),
  astSaveCustomFields: (id: string, customData: any) => req(`/api/assets/${id}/custom-fields`, { method: 'POST', body: JSON.stringify({ customData }) }),

  // ---- Migration / onboarding wizard ----
  migPlan: (): Promise<any> => req('/api/migration/plan'),
  migStatus: (): Promise<any> => req('/api/migration/status'),
  migSchema: (entity: string): Promise<any> => req(`/api/migration/schema/${entity}`),
  migTemplateUrl: (entity: string): string => withToken(`${API_BASE}/api/migration/template/${entity}`),
  migLoad: (entity: string, rows: Array<Record<string, any>>, preview: boolean, options?: any): Promise<any> =>
    req(`/api/migration/load/${entity}`, { method: 'POST', body: JSON.stringify({ rows, preview, options }) }),

  /** Column + value mapping and the date-format decision, from a sample of the
   *  file. Nothing is uploaded or written by this call. */
  migXlsxToCsv: (dto: { dataBase64: string; sheet?: string }): Promise<{ sheets: string[]; sheet: string; text: string; rows: number }> => req('/api/migration/xlsx-to-csv', { method: 'POST', body: JSON.stringify(dto) }),
  migWorkbookUrl: (area: string): string => withToken(`${API_BASE}/api/migration/workbooks/${area}`),
  /* Build 50 (Changes v13). */
  migWorkbooks: (): Promise<Array<{ area: string; title: string; steps: number }>> => req('/api/migration/workbooks'),
  migExportUrl: (entity: string): string => withToken(`${API_BASE}/api/migration/export/${entity}`),
  migAcceptBatch: (batchId: string): Promise<any> => req(`/api/migration/batches/${batchId}/accept`, { method: 'POST', body: '{}' }),
  migAnalyse: (dto: { entity: string; sample: string; delimiter?: string; dateFormat?: string }): Promise<any> =>
    req('/api/migration/analyse', { method: 'POST', body: JSON.stringify(dto) }),

  // ---- Batch loading: upload the file, don't post the rows ----------------
  // The browser never holds a request open for the duration of a load. It opens
  // a batch, posts the raw CSV in slices, starts it and polls. Closing the tab
  // does not stop the load — it is a job row drained by the server's worker.
  migCreateBatch: (dto: { entity: string; fileName?: string; mapping?: Record<string, string>; options?: any; mode?: 'preview' | 'commit' }): Promise<any> =>
    req('/api/migration/batches', { method: 'POST', body: JSON.stringify(dto) }),
  migUploadChunk: (batchId: string, seq: number, content: string): Promise<any> =>
    req(`/api/migration/batches/${batchId}/chunk`, { method: 'POST', body: JSON.stringify({ seq, content }) }),
  migStartBatch: (batchId: string): Promise<any> =>
    req(`/api/migration/batches/${batchId}/start`, { method: 'POST', body: '{}' }),
  migResumeBatch: (batchId: string): Promise<any> =>
    req(`/api/migration/batches/${batchId}/resume`, { method: 'POST', body: '{}' }),
  migRevertBatch: (batchId: string): Promise<any> =>
    req(`/api/migration/batches/${batchId}/revert`, { method: 'POST', body: '{}' }),
  migBatch: (batchId: string): Promise<any> => req(`/api/migration/batches/${batchId}`),
  migBatchRows: (batchId: string, status?: string, limit = 200): Promise<any[]> =>
    req(`/api/migration/batches/${batchId}/rows?limit=${limit}${status ? `&status=${status}` : ''}`),
  migBatches: (entity?: string): Promise<any[]> => req(`/api/migration/batches${entity ? `?entity=${entity}` : ''}`),
  /** The one-time passwords a staff-sign-in load generated. READ ONCE: the call
   *  deletes them as it returns them, and they expire by themselves whether or
   *  not anybody collects them. Never call it speculatively — a second call
   *  returns nothing, and there is no other copy anywhere. */
  migCredentials: (batchId: string): Promise<{ batchId: string; available: boolean; items: any[]; note: string }> =>
    req(`/api/migration/batches/${batchId}/credentials`, { method: 'POST', body: '{}' }),
  /** The go-live checklist: groups of items, each ok | warn | fail | skip, with a
   *  sentence an operator can act on and the screen that fixes it. Cheap — it is
   *  a handful of indexed counts — so it is safe to re-check as things are fixed. */
  migReadiness: (): Promise<any> => req('/api/migration/readiness'),
  /** The folders on the SERVER that a document manifest may read files from.
   *  Takes no argument on purpose: the browser can never name a path, only pick
   *  from the list the administrator declared. See document-source.ts. */
  migDocumentSources: (): Promise<{ sources: Array<{ id: string; path: string; ok: boolean; detail: string }>;
                                    configured: boolean; usable: number; maxBytes: number; extensions: string[]; note: string }> =>
    req('/api/migration/document-sources'),

  // ---- Annual financial statements (GPFS) ----
  stmtYears: (): Promise<any[]> => req('/api/statements/years'),
  stmtIncome: (yearId?: string): Promise<any> => req(`/api/statements/income-statement${yearId ? `?yearId=${yearId}` : ''}`),
  stmtPosition: (yearId?: string): Promise<any> => req(`/api/statements/financial-position${yearId ? `?yearId=${yearId}` : ''}`),
  stmtCashFlows: (yearId?: string): Promise<any> => req(`/api/statements/cash-flows${yearId ? `?yearId=${yearId}` : ''}`),
  stmtEquity: (yearId?: string): Promise<any> => req(`/api/statements/changes-in-equity${yearId ? `?yearId=${yearId}` : ''}`),
  stmtSs1: (yearId?: string): Promise<any> => req(`/api/statements/special-schedule-1${yearId ? `?yearId=${yearId}` : ''}`),
  stmtSavePermissible: (b: any): Promise<any> => req('/api/statements/permissible-income', { method: 'POST', body: JSON.stringify(b) }),
  stmtSpfs: (yearId?: string): Promise<any> => req(`/api/statements/spfs${yearId ? `?yearId=${yearId}` : ''}`),
  stmtSs2: (yearId?: string): Promise<any> => req(`/api/statements/special-schedule-2${yearId ? `?yearId=${yearId}` : ''}`),
  stmtSs7: (): Promise<any> => req('/api/statements/special-schedule-7'),
  stmtNotes: (yearId?: string): Promise<any> => req(`/api/statements/notes${yearId ? `?yearId=${yearId}` : ''}`),
  stmtRatios: (yearId?: string): Promise<any> => req(`/api/statements/performance-ratios${yearId ? `?yearId=${yearId}` : ''}`),
  stmtAnnual: (yearId?: string): Promise<any> => req(`/api/statements/annual${yearId ? `?yearId=${yearId}` : ''}`),
  stmtAnnualPrintUrl: (yearId?: string): string => withToken(`${API_BASE}/api/statements/annual/print${yearId ? `?yearId=${yearId}` : ''}`),

  // ---- Service Requests / CRM ----
  srStatuses: (): Promise<any[]> => req('/api/sr/statuses'),
  srCategories: (): Promise<any[]> => req('/api/sr/categories'),
  /* Build 48: the Org Structure's units (People & Payroll), each with the units above it and its level. */
  srOrgUnits: (): Promise<Array<{ id: string; name: string; kind: string; levelName: string | null; parentId: string | null; path: string; slot: 'directorate' | 'department' | 'section' | 'team'; directorateId: string | null; departmentId: string | null; sectionId: string | null; teamId: string | null }>> => req('/api/sr/org-units'),
  /* Build 39: the organisation structure Service Requests take their units from. */
  srStructure: (): Promise<{ structureId: string | null; structure?: string | null; levels?: Array<{ slot: string; name: string }>; restrictVisibility?: boolean; notifyOfficer?: boolean; effectiveStructureId?: string | null; usingDefault?: boolean }> => req('/api/sr/structure'),
  srSaveStructureOptions: (dto: { restrictVisibility?: boolean; notifyOfficer?: boolean }): Promise<any> => req('/api/sr/structure', { method: 'POST', body: JSON.stringify(dto) }),
  srStructureOfficers: (q?: string): Promise<any[]> => req(`/api/sr/structure/officers${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  srSaveStructure: (structureId: string | null): Promise<{ structureId: string | null; units: number }> => req('/api/sr/structure', { method: 'POST', body: JSON.stringify({ structureId }) }),
  srActionGroups: (): Promise<any[]> => req('/api/sr/action-groups'),
  srSaveActionGroup: (dto: any) => req('/api/sr/action-groups', { method: 'POST', body: JSON.stringify(dto) }),
  srDeleteActionGroup: (id: string) => req(`/api/sr/action-groups/${id}/delete`, { method: 'POST', body: JSON.stringify({}) }),
  srVendors: (): Promise<any[]> => req('/api/sr/vendors'),
  srWorkflows: (): Promise<any[]> => req('/api/sr/workflows'),
  srWorkflowSteps: (id: string): Promise<any[]> => req(`/api/sr/workflows/${id}/steps`),
  srWorkflow: (id: string): Promise<any> => req(`/api/sr/workflow/${id}`),
  srSaveWorkflow: (dto: any) => req('/api/sr/workflow', { method: 'POST', body: JSON.stringify(dto) }),
  srDeleteWorkflow: (id: string) => req(`/api/sr/workflow/${id}`, { method: 'DELETE' }),
  // Build 32: CRM compliance pack, parts 1 and 2.
  srPublishWorkflow: (id: string) => req(`/api/sr/workflow/${id}/publish`, { method: 'POST', body: '{}' }),
  srDiscardWorkflow: (id: string) => req(`/api/sr/workflow/${id}/discard`, { method: 'POST', body: '{}' }),
  srCompareWorkflows: (a: string, b: string): Promise<any> => req(`/api/sr/workflows/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`),
  srMoveRequestsToVersion: (dto: any): Promise<any> => req('/api/sr/workflows/move-requests', { method: 'POST', body: JSON.stringify(dto) }),
  srRequestWorkflow: (id: string): Promise<any> => req(`/api/sr/requests/${id}/workflow`),
  srSetAction: (id: string, key: string, done: boolean): Promise<any> => req(`/api/sr/requests/${id}/actions/${encodeURIComponent(key)}`, { method: 'POST', body: JSON.stringify({ done }) }),
  srUpdateBranch: (id: string, branchId: string, dto: any): Promise<any> => req(`/api/sr/requests/${id}/branches/${branchId}`, { method: 'POST', body: JSON.stringify(dto) }),
  srFinishStage: (id: string, dto: any = {}): Promise<any> => req(`/api/sr/requests/${id}/finish-stage`, { method: 'POST', body: JSON.stringify(dto) }),
  srJobWaitsFor: (id: string, jobId: string, actionKey: string | null) => req(`/api/sr/requests/${id}/jobs/${jobId}/waits-for`, { method: 'POST', body: JSON.stringify({ actionKey }) }),
  srTeamAssignment: (groupId: string): Promise<any> => req(`/api/sr/action-groups/${groupId}/assignment`),
  srSaveTeamAssignment: (groupId: string, dto: any): Promise<any> => req(`/api/sr/action-groups/${groupId}/assignment`, { method: 'POST', body: JSON.stringify(dto) }),
  srRejectionReasons: (all = false): Promise<any[]> => req(`/api/sr/rejection-reasons${all ? '?all=1' : ''}`),
  srSaveRejectionReason: (dto: any): Promise<any[]> => req('/api/sr/rejection-reasons', { method: 'POST', body: JSON.stringify(dto) }),
  srRejectAssignment: (id: string, dto: any): Promise<any> => req(`/api/sr/requests/${id}/reject-assignment`, { method: 'POST', body: JSON.stringify(dto) }),
  srRejectionReport: (from?: string, to?: string): Promise<any[]> => req(`/api/sr/reports/rejections?from=${encodeURIComponent(from || '')}&to=${encodeURIComponent(to || '')}`),
  srZoneLayers: (): Promise<any[]> => req('/api/sr/zone-layers'),
  srZones: (layerId: string): Promise<any[]> => req(`/api/sr/zone-layers/${layerId}/zones`),
  srLoadZoneLayer: (dto: any): Promise<any> => req('/api/sr/zone-layers', { method: 'POST', body: JSON.stringify(dto) }),
  srRouting: (typeId: string): Promise<any[]> => req(`/api/sr/types/${typeId}/routing`),
  srSaveRouting: (typeId: string, rules: any[]): Promise<any[]> => req(`/api/sr/types/${typeId}/routing`, { method: 'POST', body: JSON.stringify({ rules }) }),
  srMyNotifications: (): Promise<any[]> => req('/api/sr/my/notifications'),
  srMarkNotificationRead: (id: string) => req(`/api/sr/my/notifications/${id}/read`, { method: 'POST', body: '{}' }),
  /* Build 33: links, parent and children, mentions, automated messages, breach reasons. */
  srLinks: (id: string): Promise<any[]> => req(`/api/sr/requests/${id}/links`),
  srLinkSearch: (id: string, q: string): Promise<any[]> => req(`/api/sr/requests/${id}/link-search?q=${encodeURIComponent(q)}`),
  srAddLink: (id: string, b: any): Promise<any> => req(`/api/sr/requests/${id}/links`, { method: 'POST', body: JSON.stringify(b) }),
  srRemoveLink: (id: string, linkId: string, reason: string): Promise<any> => req(`/api/sr/requests/${id}/links/${linkId}/remove`, { method: 'POST', body: JSON.stringify({ reason }) }),
  srFamily: (id: string): Promise<any> => req(`/api/sr/requests/${id}/family`),
  srAddChildren: (id: string, childIds: string[]): Promise<any> => req(`/api/sr/requests/${id}/children`, { method: 'POST', body: JSON.stringify({ childIds }) }),
  srRemoveChild: (id: string, childId: string, reason: string): Promise<any> => req(`/api/sr/requests/${id}/children/${childId}/remove`, { method: 'POST', body: JSON.stringify({ reason }) }),
  srMentionable: (q: string): Promise<any[]> => req(`/api/sr/mentionable?q=${encodeURIComponent(q)}`),
  srAutoMessages: (id: string): Promise<any> => req(`/api/sr/requests/${id}/auto-messages`),
  srSetAutoMessages: (id: string, b: { off: boolean; reason: string }): Promise<any> => req(`/api/sr/requests/${id}/auto-messages`, { method: 'POST', body: JSON.stringify(b) }),
  srBreach: (id: string): Promise<any> => req(`/api/sr/requests/${id}/breach`),
  srSetBreach: (id: string, b: { code: string; text?: string }): Promise<any> => req(`/api/sr/requests/${id}/breach`, { method: 'POST', body: JSON.stringify(b) }),
  srBreachReasons: (all = false): Promise<any[]> => req(`/api/sr/breach-reasons${all ? '?all=true' : ''}`),
  srSaveBreachReason: (b: any): Promise<any[]> => req('/api/sr/breach-reasons', { method: 'POST', body: JSON.stringify(b) }),
  /* Build 33: social media and other inbound channels. */
  channelsList: (): Promise<any[]> => req('/api/channels'),
  channelsSave: (b: any): Promise<any> => req('/api/channels', { method: 'POST', body: JSON.stringify(b) }),
  channelsMessages: (code?: string): Promise<any[]> => req(`/api/channels/messages${code ? `?code=${encodeURIComponent(code)}` : ''}`),
  channelsForRequest: (id: string): Promise<any> => req(`/api/channels/requests/${id}`),
  channelsReply: (id: string, message: string): Promise<any> => req(`/api/channels/requests/${id}/reply`, { method: 'POST', body: JSON.stringify({ message }) }),
  /* Build 33: knowledge article approval. */
  kbApprovalSettings: (): Promise<any> => req('/api/kb/approval-settings'),
  kbSaveApprovalSettings: (b: any): Promise<any> => req('/api/kb/approval-settings', { method: 'POST', body: JSON.stringify(b) }),
  kbSubmit: (id: string): Promise<any> => req(`/api/kb/articles/${id}/submit`, { method: 'POST', body: '{}' }),
  kbApprove: (id: string, b: { comment?: string; publish?: boolean }): Promise<any> => req(`/api/kb/articles/${id}/approve`, { method: 'POST', body: JSON.stringify(b) }),
  kbSendBack: (id: string, comment: string): Promise<any> => req(`/api/kb/articles/${id}/send-back`, { method: 'POST', body: JSON.stringify({ comment }) }),
  /* Build 33: configuration promotion. */
  cfgSections: (): Promise<any[]> => req('/api/config-transfer/sections'),
  cfgExport: (sections?: string[]): Promise<any> => req(`/api/config-transfer/export${sections?.length ? `?sections=${encodeURIComponent(sections.join(','))}` : ''}`),
  cfgPreview: (pkg: any): Promise<any> => req('/api/config-transfer/preview', { method: 'POST', body: JSON.stringify({ package: pkg }) }),
  cfgImport: (pkg: any): Promise<any> => req('/api/config-transfer/import', { method: 'POST', body: JSON.stringify({ package: pkg }) }),
  cfgHistory: (): Promise<any[]> => req('/api/config-transfer/history'),
  cfgReverse: (id: string): Promise<any> => req(`/api/config-transfer/${id}/reverse`, { method: 'POST', body: '{}' }),
  srOverrideSla: (id: string, dto: any) => req(`/api/sr/requests/${id}/sla`, { method: 'POST', body: JSON.stringify(dto) }),
  srAiInterpret: (text: string): Promise<any> => req('/api/sr/ai/interpret', { method: 'POST', body: JSON.stringify({ text }) }),
  /** Build 27: read a report from a photo (type, description, urgency, address). Nothing is lodged. */
  srPhotoRead: (b: { image: { dataBase64: string; contentType: string }; preview?: { dataBase64: string } | null }): Promise<any> => req('/api/sr/ai/photo-read', { method: 'POST', body: JSON.stringify(b) }),
  srAiConfig: (): Promise<any> => req('/api/sr/ai/config'),
  /* Build 39: Administration, Backups. */
  backupsStatus: (): Promise<any> => req('/api/ops/backups'),
  backupsRun: (): Promise<any> => req('/api/ops/backups/run', { method: 'POST', body: '{}' }),
  /* Build 58 (Changes v18): Administration, Restore. */
  restoreStatus: (): Promise<any> => req('/api/ops/backups/restore'),
  restoreCheck: (file: string): Promise<any> => req('/api/ops/backups/restore/check', { method: 'POST', body: JSON.stringify({ file }) }),
  restoreStart: (b: { file: string; confirm: string; reason: string; otherEnvironment?: boolean }): Promise<any> => req('/api/ops/backups/restore', { method: 'POST', body: JSON.stringify(b) }),
  /* Build 66: Refresh Test from Live. */
  refreshStatus: (): Promise<any> => req('/api/ops/backups/refresh'),
  refreshCheck: (id: string): Promise<any> => req('/api/ops/backups/refresh/check', { method: 'POST', body: JSON.stringify({ id }) }),
  refreshStart: (b: { id: string; confirm: string; reason: string; contacts: 'keep' | 'scramble'; point?: string; acceptBehind?: boolean }): Promise<any> => req('/api/ops/backups/refresh', { method: 'POST', body: JSON.stringify(b) }),
  /* Build 58 (Changes v18): receipt types and counter receipts. */
  rcTypes: (all = false): Promise<any[]> => req(`/api/receipting/types${all ? '?all=true' : ''}`),
  rcSaveType: (b: any): Promise<any> => req('/api/receipting/types', { method: 'POST', body: JSON.stringify(b) }),
  rcImportTypes: (csv: string): Promise<any> => req('/api/receipting/types/import', { method: 'POST', body: JSON.stringify({ csv }) }),
  /* Build 59 (Changes v19): Receipting Codes in bulk, and every payment taken on a day. */
  rcBulkTypes: (b: { ids: string[]; action: 'delete' | 'activate' | 'deactivate' | 'set'; set?: any }): Promise<any> => req('/api/receipting/types/bulk', { method: 'POST', body: JSON.stringify(b) }),
  rcDeleteType: (id: string): Promise<any> => req(`/api/receipting/types/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  rcPaymentsTaken: (date: string, cashier?: string): Promise<any> => req(`/api/receipting/payments-taken?date=${date}${cashier ? `&cashier=${encodeURIComponent(cashier)}` : ''}`),
  rcDestinations: (): Promise<any[]> => req('/api/receipting/destinations'),
  rcSaveDestination: (b: any): Promise<any[]> => req('/api/receipting/destinations', { method: 'PUT', body: JSON.stringify(b) }),
  rcGstCodes: (): Promise<any[]> => req('/api/receipting/gst-codes'),
  rcSaveGstCode: (b: any): Promise<any[]> => req('/api/receipting/gst-codes', { method: 'PUT', body: JSON.stringify(b) }),
  rcSettings: (): Promise<any> => req('/api/receipting/settings'),
  rcSaveSettings: (b: any): Promise<any> => req('/api/receipting/settings', { method: 'PUT', body: JSON.stringify(b) }),
  rcCreate: (b: any): Promise<any> => req('/api/receipting/receipts', { method: 'POST', body: JSON.stringify(b) }),
  rcGet: (id: string): Promise<any> => req(`/api/receipting/receipts/${encodeURIComponent(id)}`),
  rcEmail: (id: string, to?: string): Promise<any> => req(`/api/receipting/receipts/${encodeURIComponent(id)}/email`, { method: 'POST', body: JSON.stringify({ to }) }),
  rcPrinted: (id: string): Promise<any> => req(`/api/receipting/receipts/${encodeURIComponent(id)}/printed`, { method: 'POST', body: '{}' }),
  rcReverse: (id: string, reason: string): Promise<any> => req(`/api/receipting/receipts/${encodeURIComponent(id)}/reverse`, { method: 'POST', body: JSON.stringify({ reason }) }),
  rcEnquiry: (q: Record<string, string>): Promise<any[]> => req(`/api/receipting/enquiry?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v != null)).toString()}`),
  rcReconciliation: (date: string, locationId?: string, userId?: string): Promise<any> => req(`/api/receipting/reconciliation?date=${date}${locationId ? `&locationId=${locationId}` : ''}${userId ? `&userId=${userId}` : ''}`),
  rcSessionReport: (id: string): Promise<any> => req(`/api/receipting/sessions/${encodeURIComponent(id)}/report`),
  /* Build 39: the Claude models offered in the Model list. */
  srAiModels: (): Promise<{ source: 'provider' | 'built-in'; models: Array<{ id: string; name: string; note: string | null }>; recommended: string }> => req('/api/sr/ai/models'),
  srSaveAiConfig: (dto: any) => req('/api/sr/ai/config', { method: 'POST', body: JSON.stringify(dto) }),
  /** Build 28: test the AI settings, a sentence and a photo. */
  srAiTest: (): Promise<{ ok: boolean; steps: Array<{ step: string; ok: boolean; detail: string }> }> => req('/api/sr/ai/test', { method: 'POST', body: '{}' }),
  srOfficers: (): Promise<any[]> => req('/api/sr/officers'),
  srTypes: (q?: string, opts: { selectable?: boolean; publicOnly?: boolean; kind?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (opts.selectable) p.set('selectable', '1');
    if (opts.publicOnly) p.set('public', '1');
    if (opts.kind) p.set('kind', opts.kind);
    const qs = p.toString();
    return req(`/api/sr/types${qs ? `?${qs}` : ''}`);
  },
  srSaveType: (dto: any) => req('/api/sr/types', { method: 'POST', body: JSON.stringify(dto) }),
  /**
   * Set ONE field on many request types at once.
   *
   * `preview: true` writes nothing and answers with exactly what would change,
   * so the confirmation an officer reads comes from the same code that does the
   * work rather than from the browser's guess about it. `acknowledgePublic` is
   * required before anything actually becomes public, because publishing a type
   * both lets residents lodge it and puts it into the AI intake's candidate set,
   * and some types are deliberately not public.
   */
  srBulkTypes: (dto: {
    ids: string[]; field: SrTypeBulkField; value: SrTypeBulkValue;
    preview?: boolean; acknowledgePublic?: boolean;
  }): Promise<SrTypeBulkResult> => req('/api/sr/types/bulk', { method: 'POST', body: JSON.stringify(dto) }),
  srCloneType: (id: string) => req(`/api/sr/types/${id}/duplicate`, { method: 'POST', body: '{}' }),
  srDeleteType: (id: string) => req(`/api/sr/types/${id}`, { method: 'DELETE' }),
  srTypeFields: (id: string): Promise<any[]> => req(`/api/sr/types/${id}/fields`),

  /* ---- Other authorities: the register, the mappings, and the referral -------
   * The register and the mappings are catalogue configuration and need
   * requests.admin on the server. Reading the register and recording a referral
   * are ordinary casework, because the officer who rang Essential Energy has to
   * be able to write down that they rang Essential Energy. */
  srAuthorities: (opts: { q?: string; activeOnly?: boolean } = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    if (opts.q) p.set('q', opts.q);
    if (opts.activeOnly) p.set('active', '1');
    const qs = p.toString();
    return req(`/api/sr/authorities${qs ? `?${qs}` : ''}`);
  },
  srAuthoritySummary: (from?: string, to?: string): Promise<any[]> => {
    const p = new URLSearchParams();
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    const qs = p.toString();
    return req(`/api/sr/authorities/summary${qs ? `?${qs}` : ''}`);
  },
  /* The referral types that have no answer left to give, because every authority
     behind them is switched off. Read so a council that correctly switches
     Sydney Water off is told which resident answers that just removed. */
  srSilencedReferrals: (): Promise<any[]> => req('/api/sr/authorities/silenced'),
  srSaveAuthority: (dto: any) => req('/api/sr/authorities', { method: 'POST', body: JSON.stringify(dto) }),
  srDeleteAuthority: (id: string) => req(`/api/sr/authorities/${id}`, { method: 'DELETE' }),
  srTypeReferrals: (typeId: string): Promise<any[]> => req(`/api/sr/types/${typeId}/referrals`),
  /* The WHOLE set for one type, replaced. A request type's authorities are one
     statement ("ours on a local road, theirs on a State road") and applying half
     of it would put a resident in front of one option with no way to tell it is
     the wrong one. */
  srSaveTypeReferrals: (typeId: string, authorities: Array<{ authorityId: string; appliesWhen?: string | null }>) =>
    req(`/api/sr/types/${typeId}/referrals`, { method: 'POST', body: JSON.stringify({ authorities }) }),
  srSetShowAsReferral: (typeId: string, show: boolean) =>
    req(`/api/sr/types/${typeId}/show-as-referral`, { method: 'POST', body: JSON.stringify({ show }) }),
  srRefer: (id: string, dto: { authorityId: string; method: string; note?: string | null; shareWithResident?: boolean }) =>
    req(`/api/sr/requests/${id}/refer`, { method: 'POST', body: JSON.stringify(dto) }),
  srClearReferral: (id: string) => req(`/api/sr/requests/${id}/refer/clear`, { method: 'POST', body: '{}' }),

  /* ---- Sending the request ON to another authority --------------------------
   * The preview is a POST that writes nothing: composing the email is a read,
   * but it takes the three disclosure choices and the list of photographs, which
   * do not belong in a query string. The server composes it, so the email an
   * officer reads before pressing send and the email that is sent are one
   * string rather than two renderings of the same intention. */
  srReferralPreview: (id: string, dto: {
    authorityId: string;
    includeReporterName?: boolean; includeReporterContact?: boolean; includeIntakeAnswers?: boolean;
    photoIds?: string[];
  }): Promise<any> => req(`/api/sr/requests/${id}/refer/preview`, { method: 'POST', body: JSON.stringify(dto) }),
  srReferralSend: (id: string, dto: {
    authorityId: string;
    includeReporterName?: boolean; includeReporterContact?: boolean; includeIntakeAnswers?: boolean;
    photoIds?: string[]; tellResident?: boolean; resend?: boolean;
  }): Promise<any> => req(`/api/sr/requests/${id}/refer/send`, { method: 'POST', body: JSON.stringify(dto) }),
  srReferralSends: (id: string): Promise<any[]> => req(`/api/sr/requests/${id}/refer/sends`),
  /* Which authorities can actually be emailed. Read by the register screen so a
     council finds out it has mapped a type to an authority with no address
     before an officer tries to send to one. */
  srSendableAuthorities: (): Promise<any[]> => req('/api/sr/authorities/sendable'),
  srLocationSearch: (q: string, kind: string): Promise<any[]> => req(`/api/sr/location-search?q=${encodeURIComponent(q)}&kind=${encodeURIComponent(kind)}`),
  srAttachments: (id: string): Promise<any[]> => req(`/api/sr/requests/${id}/attachments`),
  srAddAttachment: (id: string, dto: any) => req(`/api/sr/requests/${id}/attachments`, { method: 'POST', body: JSON.stringify(dto) }),
  srDeleteAttachment: (id: string) => req(`/api/sr/attachments/${id}`, { method: 'DELETE' }),
  /* Share a file already on a request with the customer, or stop showing it to
     them. `isPublic` is sent as a real boolean because the server refuses a body
     that is neither a yes nor a no rather than reading anything unrecognised as
     "make it private". Nothing is reprocessed: the thumbnail is made for every
     image on upload, private or not, so the next read of the resident's list
     shows the picture that is already stored. */
  srSetAttachmentVisibility: (id: string, isPublic: boolean) =>
    req(`/api/sr/attachments/${id}/visibility`, { method: 'POST', body: JSON.stringify({ isPublic }) }),
  // Fetch an attachment's bytes (authenticated) and return an object URL for <img>/download.
  srAttachmentObjectUrl: async (id: string): Promise<string> => {
    const res = await fetch(`${API_BASE}/api/sr/attachments/${id}`, { headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) } });
    if (!res.ok) throw new Error('Could not load attachment');
    return URL.createObjectURL(await res.blob());
  },
  srSaveCategory: (dto: any) => req('/api/sr/categories', { method: 'POST', body: JSON.stringify(dto) }),
  srDashboard: (q: { from?: string; to?: string; officerId?: string; typeId?: string; kind?: string; scope?: string; categoryId?: string; unitId?: string; teamId?: string; divisionId?: string } = {}): Promise<any> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    return req(`/api/sr/dashboard${p.toString() ? '?' + p.toString() : ''}`);
  },
  srKanban: (scope?: string): Promise<any[]> => req(`/api/sr/kanban${scope ? `?scope=${encodeURIComponent(scope)}` : ''}`),
  srBreakdown: (by: string, from?: string, to?: string): Promise<any[]> => req(`/api/sr/breakdown?by=${by}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`),
  srBreakdownRequests: (by: string, value: string, from?: string, to?: string): Promise<any[]> => req(`/api/sr/breakdown/requests?by=${by}&value=${encodeURIComponent(value)}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`),
  srMoveStage: (id: string, stage: string, extra?: { comment?: string; commentPublic?: boolean }) => req(`/api/sr/requests/${id}/stage`, { method: 'POST', body: JSON.stringify({ stage, ...(extra || {}) }) }),
  srRatings: (): Promise<any> => req('/api/sr/ratings'),
  srFeedbackReviewed: (id: string, reviewed = true) => req(`/api/sr/app-feedback/${id}/reviewed`, { method: 'POST', body: JSON.stringify({ reviewed }) }),
  srServiceStandards: (from?: string, to?: string): Promise<any[]> => req(`/api/sr/service-standards${from || to ? `?${from ? `from=${from}&` : ''}${to ? `to=${to}` : ''}` : ''}`),
  /** How many requests the same filters really match. The register shows the
   *  most recent 500 and pages them in the browser, so this is what lets it say
   *  so rather than presenting a capped list as the whole register. */
  srCount: (opts: { scope?: string; q?: string; customerId?: string; propertyId?: string; kind?: string } = {}): Promise<{ total: number; cap: number }> => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(opts)) if (v) p.set(k, String(v));
    return req(`/api/sr/requests/count${p.toString() ? '?' + p.toString() : ''}`);
  },
  srList: (opts: { scope?: string; q?: string; customerId?: string; propertyId?: string; kind?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    if (opts.scope) p.set('scope', opts.scope);
    if (opts.q) p.set('q', opts.q);
    if (opts.customerId) p.set('customerId', opts.customerId);
    if (opts.propertyId) p.set('propertyId', opts.propertyId);
    if (opts.kind) p.set('kind', opts.kind);
    const qs = p.toString();
    return req(`/api/sr/requests${qs ? `?${qs}` : ''}`);
  },
  srGet: (id: string): Promise<any> => req(`/api/sr/requests/${id}`),
  srHistory: (id: string): Promise<any[]> => req(`/api/sr/requests/${id}/history`),
  srSave: (dto: any) => req('/api/sr/requests', { method: 'POST', body: JSON.stringify(dto) }),
  srCheckDuplicates: (dto: { typeId?: string; propertyId?: string; locationText?: string; excludeId?: string }): Promise<{ matches: any[]; count: number }> => req('/api/sr/check-duplicates', { method: 'POST', body: JSON.stringify(dto) }),
  srCorroborate: (id: string, dto: any = {}) => req(`/api/sr/requests/${id}/corroborate`, { method: 'POST', body: JSON.stringify(dto) }),
  srChangeStatus: (id: string, dto: any) => req(`/api/sr/requests/${id}/status`, { method: 'POST', body: JSON.stringify(dto) }),
  srFinalise: (id: string, dto: any = {}) => req(`/api/sr/requests/${id}/finalise`, { method: 'POST', body: JSON.stringify(dto) }),
  srAssignToMe: (id: string) => req(`/api/sr/requests/${id}/assign-to-me`, { method: 'POST', body: '{}' }),
  srReallocate: (id: string, dto: any) => req(`/api/sr/requests/${id}/reallocate`, { method: 'POST', body: JSON.stringify(dto) }),
  srComment: (id: string, dto: any) => req(`/api/sr/requests/${id}/comment`, { method: 'POST', body: JSON.stringify(dto) }),
  srCommunication: (id: string, dto: any) => req(`/api/sr/requests/${id}/communication`, { method: 'POST', body: JSON.stringify(dto) }),
  srRate: (id: string, dto: any) => req(`/api/sr/requests/${id}/rate`, { method: 'POST', body: JSON.stringify(dto) }),
  srDelete: (id: string) => req(`/api/sr/requests/${id}`, { method: 'DELETE' }),

  // ---- Fees & Charges module ----
  feeYears: (): Promise<Array<{ id: string; code: string; label: string; status: string; isCurrent: boolean }>> => req('/api/fees/financial-years'),
  feeSummary: (): Promise<{ currentYear: string | null; byModule: Array<{ moduleCode: string; fees: number; active: number }>; charges: { count: number; outstanding: number; unpaid: number } }> => req('/api/fees/summary'),
  feeCategories: (): Promise<Array<{ id: string; code: string; name: string; moduleCode: string; sortOrder: number; isActive: boolean; feeCount: number }>> => req('/api/fees/categories'),
  saveFeeCategory: (dto: any) => req('/api/fees/categories', { method: 'POST', body: JSON.stringify(dto) }),
  deleteFeeCategory: (id: string) => req(`/api/fees/categories/${id}`, { method: 'DELETE' }),
  // fee modules (maintainable register)
  feeModules: (): Promise<Array<{ id: string; code: string; name: string; sortOrder: number; isActive: boolean; feeCount: number }>> => req('/api/fees/modules'),
  saveFeeModule: (dto: any) => req('/api/fees/modules', { method: 'POST', body: JSON.stringify(dto) }),
  deleteFeeModule: (id: string) => req(`/api/fees/modules/${id}`, { method: 'DELETE' }),
  feeGlNumbers: (): Promise<Array<{ code: string; name: string; accountType: string }>> => req('/api/fees/gl-numbers'),
  saveFeeSchedule: (feeId: string, dto: any) => req(`/api/fees/fees/${feeId}/schedule`, { method: 'POST', body: JSON.stringify(dto) }),
  fees: (q: { module?: string; q?: string; financialYearId?: string; activeOnly?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, String(v)));
    const qs = p.toString(); return req(`/api/fees/fees${qs ? `?${qs}` : ''}`);
  },
  fee: (id: string): Promise<any> => req(`/api/fees/fees/${id}`),
  saveFee: (dto: any): Promise<{ id: string }> => req('/api/fees/fees', { method: 'POST', body: JSON.stringify(dto) }),
  deleteFee: (id: string) => req(`/api/fees/fees/${id}`, { method: 'DELETE' }),
  setFeeAmount: (id: string, dto: { financialYearId: string; amount: number; adoptedDate?: string }) => req(`/api/fees/fees/${id}/amount`, { method: 'POST', body: JSON.stringify(dto) }),
  rollForwardFees: (dto: { sourceFinancialYearId?: string; targetFinancialYearId?: string; createNext?: boolean; indexationPercent?: number; roundTo?: number; overwrite?: boolean }): Promise<{ targetYear: string; targetYearId: string; feesRolled: number; skipped: number; indexationPercent: number }> => req('/api/fees/roll-forward', { method: 'POST', body: JSON.stringify(dto) }),
  quoteFee: (feeId: string, quantity = 1): Promise<any> => req(`/api/fees/quote?feeId=${feeId}&quantity=${quantity}`),
  feeStructures: (): Promise<any[]> => req('/api/fees/structures'),
  feeStructure: (id: string): Promise<any> => req(`/api/fees/structures/${id}`),
  saveFeeStructure: (dto: any): Promise<any> => req('/api/fees/structures', { method: 'POST', body: JSON.stringify(dto) }),
  deleteFeeStructure: (id: string) => req(`/api/fees/structures/${id}`, { method: 'DELETE' }),
  previewFeeStructure: (id: string, drivers: Record<string, any>): Promise<any> => req(`/api/fees/structures/${id}/preview`, { method: 'POST', body: JSON.stringify({ drivers }) }),
  feeCharges: (q: { status?: string; module?: string; customerId?: string; q?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, String(v)));
    const qs = p.toString(); return req(`/api/fees/charges${qs ? `?${qs}` : ''}`);
  },
  /** How many charges the same filters really match, and what is outstanding
   *  across all of them rather than across the visible page. */
  feeChargesCount: (q: { status?: string; module?: string; customerId?: string; q?: string } = {}): Promise<RegisterCount & { totalOutstanding: number }> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, String(v)));
    const qs = p.toString(); return req(`/api/fees/charges/count${qs ? `?${qs}` : ''}`);
  },
  /** What a fee comes to before it is charged: the schedule for the year, the
   *  quantity, GST and whether it is a bond. The form shows this so nobody
   *  raises a charge and discovers the amount afterwards. */
  feeQuote: (feeId: string, quantity = 1, financialYearId?: string): Promise<any> =>
    req(`/api/fees/quote?feeId=${encodeURIComponent(feeId)}&quantity=${quantity}`
      + (financialYearId ? `&financialYearId=${encodeURIComponent(financialYearId)}` : '')),
  raiseFee: (dto: any): Promise<any> => req('/api/fees/charges', { method: 'POST', body: JSON.stringify(dto) }),
  cancelFeeCharge: (id: string) => req(`/api/fees/charges/${id}/cancel`, { method: 'PATCH' }),

  // ---- Payments & transactions register ----
  paymentTransactions: (q: { action?: string; status?: string; customerId?: string; gateway?: string; q?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, String(v)));
    const qs = p.toString(); return req(`/api/payments/transactions${qs ? `?${qs}` : ''}`);
  },
  paymentSummary: (): Promise<{ receiptsTotal: number; refundsTotal: number; payments: number; refunds: number; bonds: number }> => req('/api/payments/summary'),
  paymentsByType: (q: { from?: string; to?: string } = {}): Promise<{ rows: Array<{ paymentType: string; count: number; amount: number; surcharge: number }>; total: number }> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, String(v)));
    return req(`/api/payments/transactions/by-type${p.toString() ? `?${p}` : ''}`);
  },
  paymentReconcile: (): Promise<{ registerNet: number; glBankMovement: number; reconciled: boolean; payments: number; refunds: number }> => req('/api/payments/reconcile'),
  takePayment: (dto: any): Promise<any> => req('/api/payments/take', { method: 'POST', body: JSON.stringify(dto) }),
  refundTransaction: (id: string, dto: any): Promise<any> => req(`/api/payments/transactions/${id}/refund`, { method: 'POST', body: JSON.stringify(dto) }),
  paymentGateways: (): Promise<Array<{ id: string; code: string; name: string; mode?: string; merchantId: string | null; billerCode: string | null; surchargePercent: number | null; isActive: boolean; isDefault: boolean; apiUrl?: string | null; username?: string | null; publishableKey?: string | null; currency?: string | null; hasPassword?: boolean; hasSecret?: boolean; bank?: string | null; capture?: string | null; pciScope?: string | null; credentials?: Array<{ key: string; label: string; secret?: boolean; required?: boolean; hint?: string }>; canAuthorise?: boolean; implemented?: boolean }>> => req('/api/payments/gateways'),
  savePaymentGateway: (dto: any) => req('/api/payments/gateways', { method: 'POST', body: JSON.stringify(dto) }),
  /* CAN THE COUNCIL ACTUALLY REACH ITS BANK with what is stored? No card and
     no money: it signs in, reads nothing of consequence, and reports what the
     bank said. It is the only way to find out whether a password nobody can
     read back was typed correctly, short of a resident trying to pay. */
  testPaymentGateway: (code: string): Promise<{
    gatewayCode: string; name: string; mode: string;
    state: 'reachable' | 'rejected' | 'unreachable' | 'unsupported';
    detail: string; status?: number | null; endpoint?: string | null;
  }> => req(`/api/payments/gateways/${encodeURIComponent(code)}/test`, { method: 'POST', body: JSON.stringify({}) }),
  /* ONE REAL TRANSACTION against the bank's TEST facility. The connection test
     proves the credential; this proves that this product builds a request the
     bank accepts, which is the other half and the half a council cannot check
     any other way. Test mode is forced on by the server, the amount is capped,
     and nothing is recorded as a payment. */
  testPaymentGatewayTransaction: (code: string, dto: any): Promise<{
    gatewayCode: string; name: string; testMode: boolean; amount: number;
    approved: boolean; pending: boolean; responseCode: string; responseText: string;
    authCode: string | null; bankReceipt: string | null; cardType: string; cardLast4: string;
    recorded: boolean;
  }> => req(`/api/payments/gateways/${encodeURIComponent(code)}/test-transaction`, { method: 'POST', body: JSON.stringify(dto) }),
  /** The gateways this build can be configured for, each with the credentials it
   *  needs and what choosing it costs the council in PCI DSS scope. Drives the
   *  settings screen, so a new gateway does not need a new form. */
  paymentGatewayCatalogue: (): Promise<Array<{ code: string; name: string; bank: string; capture: string; pciScope: string; authorises: boolean; defaultApiUrl?: string; credentials: Array<{ key: string; label: string; secret?: boolean; required?: boolean; hint?: string }> }>> => req('/api/payments/gateways/catalogue'),
  /** Payments handed to a bank that never came back. Empty in a healthy council,
   *  which is why it has to be visible the one time it is not. */
  paymentUnanswered: (limit = 100): Promise<any[]> => req(`/api/payments/unanswered?limit=${limit}`),
  paymentReconcileUnanswered: (dto: any = {}): Promise<{ asked: number; results: Array<{ reference: string; outcome: string; detail: string }> }> =>
    req('/api/payments/reconcile-unanswered', { method: 'POST', body: JSON.stringify(dto) }),
  /** Which of the council's own websites may show a payment form, and the key
   *  its web server authenticates with. The key is returned ONCE, by the save
   *  that mints it, and never again. */
  paymentEmbedConfig: (): Promise<{ enabled: boolean; allowedOrigins: string[]; tokenTtlSeconds: number; channelLabel: string; hasApiKey: boolean }> =>
    req('/api/payments/embed/config'),
  savePaymentEmbedConfig: (dto: any): Promise<{ enabled: boolean; allowedOrigins: string[]; tokenTtlSeconds: number; channelLabel: string; hasApiKey: boolean; apiKey?: string | null }> =>
    req('/api/payments/embed/config', { method: 'POST', body: JSON.stringify(dto) }),
  paymentExportUrl: (): string => withToken(`${API_BASE}/api/payments/export.csv`),
  // Roads and linear assets, and revaluing a class from a sheet (the Lockhart demonstration).
  assetLinear: (id: string): Promise<any> => req(`/api/assets/${id}/linear`),
  saveAssetLinear: (id: string, b: any): Promise<any> => req(`/api/assets/${id}/linear`, { method: 'PUT', body: JSON.stringify(b) }),
  revaluationSheetUrl: (classId: string): string => withToken(`${API_BASE}/api/assets/classes/${encodeURIComponent(classId)}/revaluation-sheet`),
  importRevaluationSheet: (b: { csv: string; date?: string; preview: boolean }): Promise<any> => req('/api/assets/revaluation-import', { method: 'POST', body: JSON.stringify(b) }),

  // ---- Waste Bookings module ----
  wasteTypes: (activeOnly = false): Promise<any[]> => req(`/api/waste/booking-types${activeOnly ? '?activeOnly=1' : ''}`),
  wasteTypeFields: (id: string): Promise<any[]> => req(`/api/waste/booking-types/${id}/fields`),
  saveWasteType: (dto: any) => req('/api/waste/booking-types', { method: 'POST', body: JSON.stringify(dto) }),
  deleteWasteType: (id: string) => req(`/api/waste/booking-types/${id}`, { method: 'DELETE' }),
  wasteEntitlement: (typeId: string, propertyId?: string): Promise<any> => req(`/api/waste/entitlement?typeId=${typeId}${propertyId ? `&propertyId=${propertyId}` : ''}`),
  wasteSlots: (q: { typeId?: string; from?: string; to?: string; upcomingOnly?: boolean } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, v === true ? '1' : String(v)));
    const qs = p.toString(); return req(`/api/waste/slots${qs ? `?${qs}` : ''}`);
  },
  saveWasteSlot: (dto: any) => req('/api/waste/slots', { method: 'POST', body: JSON.stringify(dto) }),
  deleteWasteSlot: (id: string) => req(`/api/waste/slots/${id}`, { method: 'DELETE' }),
  wasteInterpret: (text: string): Promise<any> => req('/api/waste/ai/interpret', { method: 'POST', body: JSON.stringify({ text }) }),
  wasteGuide: (q?: string): Promise<any[]> => req(`/api/waste/guide${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  saveWasteGuide: (dto: any) => req('/api/waste/guide', { method: 'POST', body: JSON.stringify(dto) }),
  deleteWasteGuide: (id: string) => req(`/api/waste/guide/${id}`, { method: 'DELETE' }),
  wasteBookings: (q: { status?: string; scope?: string; customerId?: string; propertyId?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, String(v)));
    const qs = p.toString(); return req(`/api/waste/bookings${qs ? `?${qs}` : ''}`);
  },
  /** How many waste bookings the same filters really match, and the fees raised
   *  across all of them rather than across the 500 the register shows. */
  wasteBookingsCount: (q: { status?: string; scope?: string; customerId?: string; propertyId?: string } = {}): Promise<RegisterCount & { totalFees: number }> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, String(v)));
    const qs = p.toString(); return req(`/api/waste/bookings/count${qs ? `?${qs}` : ''}`);
  },
  wasteBooking: (id: string): Promise<any> => req(`/api/waste/bookings/${id}`),
  saveWasteBooking: (dto: any) => req('/api/waste/bookings', { method: 'POST', body: JSON.stringify(dto) }),
  wasteSchedule: (id: string, dto: any) => req(`/api/waste/bookings/${id}/schedule`, { method: 'POST', body: JSON.stringify(dto) }),
  wasteCollect: (id: string) => req(`/api/waste/bookings/${id}/collect`, { method: 'POST' }),
  wasteCancel: (id: string, dto: any = {}) => req(`/api/waste/bookings/${id}/cancel`, { method: 'POST', body: JSON.stringify(dto) }),
  wasteReschedule: (id: string, dto: any) => req(`/api/waste/bookings/${id}/reschedule`, { method: 'POST', body: JSON.stringify(dto) }),
  wasteBookingHistory: (id: string): Promise<any[]> => req(`/api/waste/bookings/${id}/history`),
  wasteBookingComment: (id: string, dto: any) => req(`/api/waste/bookings/${id}/comment`, { method: 'POST', body: JSON.stringify(dto) }),
  wasteBookingComms: (id: string): Promise<any[]> => req(`/api/waste/bookings/${id}/communications`),
  wasteAddComm: (id: string, dto: any) => req(`/api/waste/bookings/${id}/communications`, { method: 'POST', body: JSON.stringify(dto) }),
  wasteAddPhoto: (id: string, dto: any) => req(`/api/waste/bookings/${id}/attachments`, { method: 'POST', body: JSON.stringify(dto) }),
  wasteNoticeboard: (status = 'active'): Promise<any[]> => req(`/api/waste/noticeboard?status=${status}`),
  wasteClaim: (id: string, dto: any = {}) => req(`/api/waste/noticeboard/${id}/claim`, { method: 'POST', body: JSON.stringify(dto) }),
  wasteWithdraw: (id: string) => req(`/api/waste/noticeboard/${id}/withdraw`, { method: 'POST' }),
  wasteSummary: (): Promise<any> => req('/api/waste/summary'),
  wasteYearConfigs: (): Promise<any[]> => req('/api/waste/year-config'),
  saveWasteYearConfig: (dto: any) => req('/api/waste/year-config', { method: 'POST', body: JSON.stringify(dto) }),
  addWasteYear: (year?: number) => req('/api/waste/year-config/add', { method: 'POST', body: JSON.stringify({ year }) }),
  // `excludeBookingId` is the booking being edited: without it the day that
  // booking already occupies counts against its own capacity, so the picker
  // shows it as full and an officer cannot re-save the date it is already on.
  wasteBookableDays: (from?: string, to?: string): Promise<{ from: string; to: string; days: Array<{ date: string; day: string; configured: boolean; on: boolean; max: number; booked: number; available: number | null; bookable: boolean; reason: string | null }> }> =>
    req(`/api/waste/bookable-days?${new URLSearchParams(Object.entries({ from, to }).filter(([, v]) => !!v) as [string, string][]).toString()}`),
  wasteCalendar: (from?: string, to?: string, excludeBookingId?: string): Promise<any> =>
    req(`/api/waste/calendar?${new URLSearchParams(Object.entries({ from, to, excludeBookingId }).filter(([, v]) => !!v) as [string, string][]).toString()}`),
  wasteDayCapacity: (date: string): Promise<any> => req(`/api/waste/day-capacity?date=${date}`),
  wasteSettings: (): Promise<any> => req('/api/waste/settings'),
  saveWasteSettings: (dto: any) => req('/api/waste/settings', { method: 'POST', body: JSON.stringify(dto) }),
  wasteCollections: (date?: string): Promise<any> => req(`/api/waste/collections${date ? `?date=${date}` : ''}`),
  wasteUpcomingCollections: (): Promise<any> => req('/api/waste/collections/upcoming'),

  // ---- Knowledge Base -------------------------------------------------------
  kbDashboard: (): Promise<any> => req('/api/kb/dashboard'),
  kbCategories: (): Promise<any[]> => req('/api/kb/categories'),
  kbAuthors: (): Promise<any[]> => req('/api/kb/authors'),
  saveKbCategory: (dto: any) => req('/api/kb/categories', { method: 'POST', body: JSON.stringify(dto) }),
  deleteKbCategory: (id: string) => req(`/api/kb/categories/${id}`, { method: 'DELETE' }),
  kbArticles: (q: { q?: string; categoryId?: string; status?: string; favoritesOnly?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    return req(`/api/kb/articles${p.toString() ? '?' + p.toString() : ''}`);
  },
  /** How many articles the same filters really match, rather than the 500 the
   *  register shows. An article that cannot be found does not exist. */
  kbArticlesCount: (q: { q?: string; categoryId?: string; status?: string; favoritesOnly?: string } = {}): Promise<RegisterCount> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    return req(`/api/kb/articles/count${p.toString() ? '?' + p.toString() : ''}`);
  },
  kbArticle: (id: string): Promise<any> => req(`/api/kb/articles/${id}`),
  saveKbArticle: (dto: any) => req('/api/kb/articles', { method: 'POST', body: JSON.stringify(dto) }),
  deleteKbArticle: (id: string) => req(`/api/kb/articles/${id}`, { method: 'DELETE' }),
  kbFavorite: (id: string, on: boolean) => req(`/api/kb/articles/${id}/favorite`, { method: 'POST', body: JSON.stringify({ on }) }),
  kbGenerate: (dto: { url: string; title?: string }): Promise<any> => req('/api/kb/generate', { method: 'POST', body: JSON.stringify(dto) }),
  kbEmailArticle: (id: string, dto: any) => req(`/api/kb/articles/${id}/email`, { method: 'POST', body: JSON.stringify(dto) }),
  kbEmailPreview: (id: string, audience = 'external'): Promise<any> => req(`/api/kb/articles/${id}/email-preview?audience=${audience}`),
  kbAttachments: (id: string): Promise<any[]> => req(`/api/kb/articles/${id}/attachments`),
  kbAddAttachment: (id: string, dto: any) => req(`/api/kb/articles/${id}/attachments`, { method: 'POST', body: JSON.stringify(dto) }),
  kbSetAttachmentPublic: (id: string, isPublic: boolean) => req(`/api/kb/attachments/${id}/public`, { method: 'POST', body: JSON.stringify({ isPublic }) }),
  kbDeleteAttachment: (id: string) => req(`/api/kb/attachments/${id}`, { method: 'DELETE' }),
  kbAttachmentUrl: (id: string) => `/api/kb/attachments/${id}`,
  wasteNavigationPlan: (date?: string): Promise<any> => req(`/api/waste/navigation-plan${date ? `?date=${date}` : ''}`),
  wasteBulkComplete: (ids: string[]) => req('/api/waste/collections/complete', { method: 'POST', body: JSON.stringify({ ids }) }),
  wasteDashboard: (q: { from?: string; to?: string; typeId?: string } = {}): Promise<any> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    return req(`/api/waste/dashboard${p.toString() ? '?' + p.toString() : ''}`);
  },
  wasteAttachmentUrl: (id: string): string => withToken(`${API_BASE}/api/waste/attachments/${id}`),

  // ---- Venue Hire module ----
  venueCarts: (): Promise<any[]> => req('/api/venue/carts'),
  venueCart: (id: string): Promise<any> => req(`/api/venue/carts/${id}`),
  venueCreateCart: (b: any) => req('/api/venue/carts', { method: 'POST', body: JSON.stringify(b) }),
  venueApproveCart: (id: string) => req(`/api/venue/carts/${id}/approve`, { method: 'POST', body: '{}' }),
  venues: (activeOnly = false): Promise<any[]> => req(`/api/venue/venues${activeOnly ? '?activeOnly=1' : ''}`),
  venueFields: (id: string): Promise<any[]> => req(`/api/venue/venues/${id}/fields`),
  venueFeeOptions: (): Promise<any[]> => req('/api/venue/fee-options'),
  saveVenue: (dto: any) => req('/api/venue/venues', { method: 'POST', body: JSON.stringify(dto) }),
  deleteVenue: (id: string) => req(`/api/venue/venues/${id}`, { method: 'DELETE' }),
  venueAvailability: (venueId: string, startAt: string, endAt: string, excludeId?: string): Promise<any> =>
    req(`/api/venue/availability?venueId=${venueId}&startAt=${encodeURIComponent(startAt)}&endAt=${encodeURIComponent(endAt)}${excludeId ? `&excludeId=${excludeId}` : ''}`),
  // Available start-times for a given date + duration (staff slot picker).
  // `excludeId` is the booking being moved — its own slot is not a clash.
  venueTimes: (venueId: string, date: string, durationMinutes: number, excludeId?: string, recurrence?: any): Promise<any> =>
    req(`/api/venue/venues/${venueId}/times?date=${encodeURIComponent(date)}&duration=${durationMinutes}${excludeId ? `&excludeId=${excludeId}` : ''}${recurrence ? `&recurrence=${encodeURIComponent(JSON.stringify(recurrence))}` : ''}`),
  // A series as one thing: its dates and fees, paid together, moved by date or weekday.
  venueSeries: (id: string): Promise<any> => req(`/api/venue/bookings/${id}/series`),
  venueSeriesPayment: (id: string, b: any): Promise<any> => req(`/api/venue/bookings/${id}/series/payment`, { method: 'POST', body: JSON.stringify(b) }),
  venueSeriesReschedule: (id: string, b: any): Promise<any> => req(`/api/venue/bookings/${id}/series/reschedule`, { method: 'POST', body: JSON.stringify(b) }),
  venueQuoteCart: (b: any): Promise<any> => req('/api/venue/carts/quote', { method: 'POST', body: JSON.stringify(b) }),
  // Which dates the venue is open for (and why not, when it isn't) — the same
  // answer the resident app's date step is built from.
  venueOpenings: (venueId: string, from: string, to: string): Promise<any> =>
    req(`/api/venue/venues/${venueId}/openings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  // ---- Customer Appointments (Concierge) ----
  appointmentHosts: (activeOnly = false): Promise<any[]> => req(`/api/appointments/hosts${activeOnly ? '?activeOnly=1' : ''}`),
  // When a host is actually free on a date — the counter and the resident app are
  // given the same answer, so they cannot offer different diaries.
  appointmentHostTimes: (hostId: string, date: string, durationMinutes: number): Promise<any> =>
    req(`/api/appointments/hosts/${hostId}/times?date=${encodeURIComponent(date)}&duration=${durationMinutes}`),
  saveAppointmentHost: (dto: any) => req('/api/appointments/hosts', { method: 'POST', body: JSON.stringify(dto) }),
  deleteAppointmentHost: (id: string) => req(`/api/appointments/hosts/${id}`, { method: 'DELETE' }),
  appointments: (q: { from?: string; to?: string; customerId?: string; hostId?: string; status?: string; qtext?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    if (q.from) p.set('from', q.from); if (q.to) p.set('to', q.to); if (q.customerId) p.set('customerId', q.customerId);
    if (q.hostId) p.set('hostId', q.hostId); if (q.status) p.set('status', q.status); if (q.qtext) p.set('q', q.qtext);
    const s = p.toString(); return req(`/api/appointments${s ? '?' + s : ''}`);
  },
  /** How many appointments the same filters really match, rather than the 1,000
   *  the register shows. */
  appointmentsCount: (q: { from?: string; to?: string; customerId?: string; hostId?: string; status?: string; qtext?: string } = {}): Promise<RegisterCount> => {
    const p = new URLSearchParams();
    if (q.from) p.set('from', q.from); if (q.to) p.set('to', q.to); if (q.customerId) p.set('customerId', q.customerId);
    if (q.hostId) p.set('hostId', q.hostId); if (q.status) p.set('status', q.status); if (q.qtext) p.set('q', q.qtext);
    const s = p.toString(); return req(`/api/appointments/count${s ? '?' + s : ''}`);
  },
  appointment: (id: string): Promise<any> => req(`/api/appointments/${id}`),
  saveAppointment: (dto: any): Promise<any> => req('/api/appointments', { method: 'POST', body: JSON.stringify(dto) }),
  setAppointmentStatus: (id: string, dto: any) => req(`/api/appointments/${id}/status`, { method: 'POST', body: JSON.stringify(dto) }),
  confirmAppointment: (id: string) => req(`/api/appointments/${id}/confirm`, { method: 'POST', body: '{}' }),
  checkinAppointment: (id: string) => req(`/api/appointments/${id}/checkin`, { method: 'POST', body: '{}' }),
  checkoutAppointment: (id: string) => req(`/api/appointments/${id}/checkout`, { method: 'POST', body: '{}' }),
  cancelAppointment: (id: string, dto: any = {}) => req(`/api/appointments/${id}/cancel`, { method: 'POST', body: JSON.stringify(dto) }),

  venueQuote: (dto: any): Promise<any> => req('/api/venue/quote', { method: 'POST', body: JSON.stringify(dto) }),
  venueCostsPreview: (dto: any): Promise<any> => req('/api/venue/costs', { method: 'POST', body: JSON.stringify(dto) }),
  venueBookings: (q: { status?: string; venueId?: string; customerId?: string; scope?: string; from?: string; to?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, String(v)));
    const qs = p.toString(); return req(`/api/venue/bookings${qs ? `?${qs}` : ''}`);
  },
  /** How many hire bookings the same filters really match, and the hire income
   *  across all of them rather than across the 500 the register shows. */
  venueBookingsCount: (q: { status?: string; venueId?: string; customerId?: string; scope?: string; from?: string; to?: string } = {}): Promise<RegisterCount & { totalFees: number }> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, String(v)));
    const qs = p.toString(); return req(`/api/venue/bookings/count${qs ? `?${qs}` : ''}`);
  },
  venueBooking: (id: string): Promise<any> => req(`/api/venue/bookings/${id}`),
  saveVenueBooking: (dto: any) => req('/api/venue/bookings', { method: 'POST', body: JSON.stringify(dto) }),
  venueApprove: (id: string, dto: any = {}) => req(`/api/venue/bookings/${id}/approve`, { method: 'POST', body: JSON.stringify(dto) }),
  venueDecline: (id: string, dto: any = {}) => req(`/api/venue/bookings/${id}/decline`, { method: 'POST', body: JSON.stringify(dto) }),
  venueConfirm: (id: string) => req(`/api/venue/bookings/${id}/confirm`, { method: 'POST' }),
  venueComplete: (id: string, dto: any = {}) => req(`/api/venue/bookings/${id}/complete`, { method: 'POST', body: JSON.stringify(dto) }),
  venueCancel: (id: string, dto: any = {}) => req(`/api/venue/bookings/${id}/cancel`, { method: 'POST', body: JSON.stringify(dto) }),
  venueBookingFinance: (id: string): Promise<any> => req(`/api/venue/bookings/${id}/finance`),
  venueBookingHistory: (id: string): Promise<any[]> => req(`/api/venue/bookings/${id}/history`),
  venueBookingCosts: (id: string): Promise<any> => req(`/api/venue/bookings/${id}/costs`),
  venueBookingConfirmation: (id: string): Promise<any> => req(`/api/venue/bookings/${id}/confirmation`),
  venueTakePayment: (id: string, dto: any) => req(`/api/venue/bookings/${id}/payment`, { method: 'POST', body: JSON.stringify(dto) }),
  venueRefund: (id: string, dto: any) => req(`/api/venue/bookings/${id}/refund`, { method: 'POST', body: JSON.stringify(dto) }),
  venueConfirmHold: (id: string) => req(`/api/venue/bookings/${id}/confirm-hold`, { method: 'POST' }),
  venueCalendar: (q: { from?: string; to?: string; facilityType?: string; masterId?: string; venueId?: string } = {}): Promise<any> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    return req(`/api/venue/calendar${p.toString() ? '?' + p.toString() : ''}`);
  },
  venueSettings: (): Promise<any> => req('/api/venue/settings'),
  saveVenueSettings: (dto: any) => req('/api/venue/settings', { method: 'POST', body: JSON.stringify(dto) }),
  venueTentativePolicy: (id: string): Promise<any> => req(`/api/venue/venues/${id}/tentative-policy`),
  venueExpireHolds: () => req('/api/venue/expire-holds', { method: 'POST' }),
  venueReconcileBonds: (): Promise<any> => req('/api/venue/reconcile-bonds'),
  venueSummary: (): Promise<any> => req('/api/venue/summary'),
  venueDashboard: (q: { from?: string; to?: string; venueId?: string } = {}): Promise<any> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    return req(`/api/venue/dashboard${p.toString() ? '?' + p.toString() : ''}`);
  },
  // hierarchy, fee framework, worklists
  venueMasters: (): Promise<any[]> => req('/api/venue/masters'),
  venueFinancialYears: (): Promise<any[]> => req('/api/venue/financial-years'),
  venueIncomplete: (): Promise<any[]> => req('/api/venue/incomplete'),
  venueBreakdown: (): Promise<any[]> => req('/api/venue/breakdown'),
  venueFeeSections: (): Promise<any[]> => req('/api/venue/fee-sections'),
  venueFeeCategories: (): Promise<any[]> => req('/api/venue/fee-categories'),
  saveVenueFeeCategory: (dto: any) => req('/api/venue/fee-categories', { method: 'POST', body: JSON.stringify(dto) }),
  saveVenueFeeComponent: (dto: any) => req('/api/venue/fee-components', { method: 'POST', body: JSON.stringify(dto) }),
  deleteVenueFeeComponent: (id: string) => req(`/api/venue/fee-components/${id}`, { method: 'DELETE' }),
  saveVenueFeeSection: (dto: any) => req('/api/venue/fee-sections', { method: 'POST', body: JSON.stringify(dto) }),
  deleteVenueFeeSection: (id: string) => req(`/api/venue/fee-sections/${id}`, { method: 'DELETE' }),
  venueFeeScheduleFor: (id: string, financialYearId?: string): Promise<any> => req(`/api/venue/venues/${id}/fees${financialYearId ? `?financialYearId=${financialYearId}` : ''}`),
  saveVenueFeeSchedule: (id: string, financialYearId: string | undefined, values: any[]) => req(`/api/venue/venues/${id}/fees`, { method: 'POST', body: JSON.stringify({ financialYearId, values }) }),
  venueHours: (id: string): Promise<any[]> => req(`/api/venue/venues/${id}/hours`),
  saveVenueHours: (id: string, hours: any[]) => req(`/api/venue/venues/${id}/hours`, { method: 'POST', body: JSON.stringify({ hours }) }),
  venueCopyFees: (id: string, fromVenueId: string, financialYearId?: string) => req(`/api/venue/venues/${id}/fees/copy-from`, { method: 'POST', body: JSON.stringify({ fromVenueId, financialYearId }) }),
  venueApplyFeesToFields: (id: string, financialYearId?: string) => req(`/api/venue/venues/${id}/fees/apply-to-fields`, { method: 'POST', body: JSON.stringify({ financialYearId }) }),
  venueCopyHours: (id: string, fromVenueId: string) => req(`/api/venue/venues/${id}/hours/copy-from`, { method: 'POST', body: JSON.stringify({ fromVenueId }) }),
  venueApplyHoursToFields: (id: string) => req(`/api/venue/venues/${id}/hours/apply-to-fields`, { method: 'POST' }),
  venueExclusions: (id: string): Promise<{ candidates: any[]; excluded: string[] }> => req(`/api/venue/venues/${id}/exclusions`),
  saveVenueExclusions: (id: string, excludedIds: string[]) => req(`/api/venue/venues/${id}/exclusions`, { method: 'POST', body: JSON.stringify({ excludedIds }) }),
  venueFacilityTypes: (): Promise<any[]> => req('/api/venue/facility-types'),
  saveVenueFacilityType: (dto: any) => req('/api/venue/facility-types', { method: 'POST', body: JSON.stringify(dto) }),
  deleteVenueFacilityType: (id: string) => req(`/api/venue/facility-types/${id}`, { method: 'DELETE' }),
  venueEventTypes: (): Promise<any[]> => req('/api/venue/event-types'),
  saveVenueEventType: (dto: any) => req('/api/venue/event-types', { method: 'POST', body: JSON.stringify(dto) }),
  deleteVenueEventType: (id: string) => req(`/api/venue/event-types/${id}`, { method: 'DELETE' }),
  venueVenueTypes: (): Promise<any[]> => req('/api/venue/venue-types'),
  saveVenueVenueType: (dto: any) => req('/api/venue/venue-types', { method: 'POST', body: JSON.stringify(dto) }),
  deleteVenueVenueType: (id: string) => req(`/api/venue/venue-types/${id}`, { method: 'DELETE' }),
  venueMap: (): Promise<any[]> => req('/api/venue/map'),

  // ---- Community & Stakeholder Engagement CRM -------------------------------
  commDashboard: (): Promise<any> => req('/api/community/dashboard'),
  commSettings: (): Promise<any> => req('/api/community/settings'),
  commSaveSettings: (dto: any) => req('/api/community/settings', { method: 'POST', body: JSON.stringify(dto) }),
  commSegments: (): Promise<any[]> => req('/api/community/segments'),
  commSaveSegment: (dto: any) => req('/api/community/segments', { method: 'POST', body: JSON.stringify(dto) }),
  commDeleteSegment: (id: string) => req(`/api/community/segments/${id}`, { method: 'DELETE' }),
  commOrganisations: (q?: string, orgType?: string): Promise<any[]> => req(`/api/community/organisations${q || orgType ? `?${new URLSearchParams({ ...(q ? { q } : {}), ...(orgType ? { orgType } : {}) }).toString()}` : ''}`),
  commOrganisation: (id: string): Promise<any> => req(`/api/community/organisations/${id}`),
  commSaveOrganisation: (dto: any) => req('/api/community/organisations', { method: 'POST', body: JSON.stringify(dto) }),
  commDeleteOrganisation: (id: string) => req(`/api/community/organisations/${id}`, { method: 'DELETE' }),
  commContacts: (filter: any = {}): Promise<any[]> => req('/api/community/contacts/search', { method: 'POST', body: JSON.stringify(filter) }),
  /** How many contacts the same filters really match, against the 500 the register
   *  shows. A POST taking the same body as the search it counts, so the two cannot
   *  be handed different filters. */
  commContactsCount: (filter: any = {}): Promise<RegisterCount> => req('/api/community/contacts/search/count', { method: 'POST', body: JSON.stringify(filter) }),
  commContact: (id: string): Promise<any> => req(`/api/community/contacts/${id}`),
  commSaveContact: (dto: any) => req('/api/community/contacts', { method: 'POST', body: JSON.stringify(dto) }),
  commDeleteContact: (id: string) => req(`/api/community/contacts/${id}`, { method: 'DELETE' }),
  commVerifyContact: (id: string) => req(`/api/community/contacts/${id}/verify`, { method: 'POST' }),
  commBulkTag: (contactIds: string[], segmentIds: string[], mode: 'add' | 'remove') => req('/api/community/contacts/bulk-tag', { method: 'POST', body: JSON.stringify({ contactIds, segmentIds, mode }) }),
  commImport: (rows: any[]) => req('/api/community/import', { method: 'POST', body: JSON.stringify({ rows }) }),
  commSaveGrant: (dto: any) => req('/api/community/grants', { method: 'POST', body: JSON.stringify(dto) }),
  commDeleteGrant: (id: string) => req(`/api/community/grants/${id}`, { method: 'DELETE' }),
  commPreviewAudience: (audience: any, channel = 'email'): Promise<any> => req('/api/community/audience/preview', { method: 'POST', body: JSON.stringify({ audience, channel }) }),
  commCampaigns: (): Promise<any[]> => req('/api/community/campaigns'),
  commCampaign: (id: string): Promise<any> => req(`/api/community/campaigns/${id}`),
  commSaveCampaign: (dto: any) => req('/api/community/campaigns', { method: 'POST', body: JSON.stringify(dto) }),
  commSendCampaign: (id: string) => req(`/api/community/campaigns/${id}/send`, { method: 'POST' }),
  commDeleteCampaign: (id: string) => req(`/api/community/campaigns/${id}`, { method: 'DELETE' }),
  commReminders: (): Promise<any[]> => req('/api/community/reminders'),
  commSaveReminder: (dto: any) => req('/api/community/reminders', { method: 'POST', body: JSON.stringify(dto) }),
  commRunReminder: (id: string) => req(`/api/community/reminders/${id}/run`, { method: 'POST' }),
  commDeleteReminder: (id: string) => req(`/api/community/reminders/${id}`, { method: 'DELETE' }),

  // ---- Events calendar -----------------------------------------------------
  commEvents: (opts: { from?: string; to?: string; category?: string; status?: string } = {}): Promise<any[]> => {
    const q = new URLSearchParams(Object.entries(opts).filter(([, v]) => v != null && v !== '') as [string, string][]).toString();
    return req(`/api/community/events${q ? `?${q}` : ''}`);
  },
  commEvent: (id: string): Promise<any> => req(`/api/community/events/${id}`),
  commSaveEvent: (dto: any) => req('/api/community/events', { method: 'POST', body: JSON.stringify(dto) }),
  commSetEventStatus: (id: string, status: string) => req(`/api/community/events/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  commDeleteEvent: (id: string) => req(`/api/community/events/${id}`, { method: 'DELETE' }),
  commSaveEventReminder: (eventId: string, dto: any) => req(`/api/community/events/${eventId}/reminders`, { method: 'POST', body: JSON.stringify(dto) }),

  // ---- Event management: types, search, attendees, invitations, RSVP -------
  /** Which of the module's permissions this officer actually holds. The server
   *  answers; the client does not keep its own copy of the rule. */
  commMyAccess: (): Promise<{ view: boolean; edit: boolean; delete: boolean; attendees: boolean; send: boolean; export: boolean; config: boolean }> =>
    req('/api/community/my-access'),
  commEventTypes: (activeOnly?: boolean): Promise<any[]> => req(`/api/community/event-types${activeOnly ? '?activeOnly=1' : ''}`),
  commSaveEventType: (dto: any) => req('/api/community/event-types', { method: 'POST', body: JSON.stringify(dto) }),
  commDeleteEventType: (id: string) => req(`/api/community/event-types/${id}`, { method: 'DELETE' }),
  /** POST, because the filter is a structured object — the same shape as the
   *  contacts search. It is still a read, and the server gates it as one. */
  commSearchEvents: (filter: any = {}): Promise<{ total: number; limit: number; offset: number; rows: any[] }> =>
    req('/api/community/events/search', { method: 'POST', body: JSON.stringify(filter) }),
  commAttendees: (eventId: string): Promise<any> => req(`/api/community/events/${eventId}/attendees`),
  commAddAttendees: (eventId: string, dto: any) => req(`/api/community/events/${eventId}/attendees`, { method: 'POST', body: JSON.stringify(dto) }),
  commUpdateAttendee: (eventId: string, attendeeId: string, dto: any) =>
    req(`/api/community/events/${eventId}/attendees/${attendeeId}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  commRemoveAttendee: (eventId: string, attendeeId: string) =>
    req(`/api/community/events/${eventId}/attendees/${attendeeId}`, { method: 'DELETE' }),
  commRecordRsvp: (eventId: string, attendeeId: string, dto: any) =>
    req(`/api/community/events/${eventId}/attendees/${attendeeId}/rsvp`, { method: 'POST', body: JSON.stringify(dto) }),
  commAttendeeSearch: (q: string, eventId?: string): Promise<any> =>
    req(`/api/community/attendee-search?${new URLSearchParams({ q, ...(eventId ? { eventId } : {}) }).toString()}`),
  commInvite: (eventId: string, dto: any) => req(`/api/community/events/${eventId}/invite`, { method: 'POST', body: JSON.stringify(dto) }),
  commNotifyAttendees: (eventId: string, dto: any) => req(`/api/community/events/${eventId}/notify`, { method: 'POST', body: JSON.stringify(dto) }),
  commEventMessages: (eventId: string): Promise<any[]> => req(`/api/community/events/${eventId}/messages`),
  /** How many rows that send log really holds, and how many of them need acting on.
   *  Bounded by one event and still reachable: a public meeting with three thousand
   *  invitations plus two reminder batches is nine thousand rows. */
  commEventMessagesCount: (eventId: string): Promise<RegisterCount & { problems: number }> => req(`/api/community/events/${eventId}/messages/count`),
  commEventExports: (eventId: string): Promise<any[]> => req(`/api/community/events/${eventId}/exports`),
  /** Personal information leaving the system: the server logs every call. */
  commExportAttendees: (eventId: string): Promise<{ event: any; columns: string[]; rows: any[] }> =>
    req(`/api/community/events/${eventId}/attendees-export`),
  /** `totals` is counted in the database over the WHOLE predicate, and the two
   *  arrays are capped at 1,000 each. They used to be one number: the screen printed
   *  the arrays' lengths and the button beside them sends the prompt to everyone the
   *  predicate matches — so a council with four thousand unconfirmed contacts read
   *  "1,000" and then sent four thousand emails. There is no un-send. */
  commStaleRegister: (): Promise<{ contacts: any[]; organisations: any[]; totals: { contacts: number; organisations: number }; cap: number }> =>
    req('/api/community/stale-register'),
  commVerifyOrganisation: (id: string) => req(`/api/community/organisations/${id}/verify`, { method: 'POST' }),
  commRunUpdateReminders: (dto: any = {}) => req('/api/community/update-details/run', { method: 'POST', body: JSON.stringify(dto) }),

  // ---- Consultations (Online Community Engagement Hub) ---------------------
  engProjects: (q?: string, status?: string): Promise<any[]> => req(`/api/community/projects${q || status ? `?${new URLSearchParams({ ...(q ? { q } : {}), ...(status ? { status } : {}) }).toString()}` : ''}`),
  engProject: (id: string): Promise<any> => req(`/api/community/projects/${id}`),
  engSaveProject: (dto: any) => req('/api/community/projects', { method: 'POST', body: JSON.stringify(dto) }),
  engSetProjectStatus: (id: string, status: string) => req(`/api/community/projects/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  engDeleteProject: (id: string) => req(`/api/community/projects/${id}`, { method: 'DELETE' }),
  engReport: (id: string, from?: string, to?: string): Promise<any> => req(`/api/community/projects/${id}/report${from || to ? `?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString()}` : ''}`),
  engHubReport: (from?: string, to?: string): Promise<any> => req(`/api/community/engagement-report${from || to ? `?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString()}` : ''}`),
  engSendUpdate: (id: string, subject: string, body: string) => req(`/api/community/projects/${id}/update-email`, { method: 'POST', body: JSON.stringify({ subject, body }) }),
  engSaveKeyDate: (dto: any) => req('/api/community/key-dates', { method: 'POST', body: JSON.stringify(dto) }),
  engDeleteKeyDate: (id: string) => req(`/api/community/key-dates/${id}`, { method: 'DELETE' }),
  engSaveLibraryItem: (dto: any) => req('/api/community/library', { method: 'POST', body: JSON.stringify(dto) }),
  engDeleteLibraryItem: (id: string) => req(`/api/community/library/${id}`, { method: 'DELETE' }),
  engSaveSurvey: (dto: any) => req('/api/community/surveys', { method: 'POST', body: JSON.stringify(dto) }),
  engDeleteSurvey: (id: string) => req(`/api/community/surveys/${id}`, { method: 'DELETE' }),
  engParticipants: (q?: string): Promise<any[]> => req(`/api/community/participants${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  /** How many community members there really are, against the newest 2,000 the
   *  register shows. The screen used to infer this from `rows.length >= 2000`,
   *  which cannot name the real number and apologises for nothing on a register
   *  holding exactly two thousand. */
  engParticipantsCount: (q?: string): Promise<RegisterCount> => req(`/api/community/participants/count${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  engSaveParticipant: (dto: any) => req('/api/community/participants', { method: 'POST', body: JSON.stringify(dto) }),
  engSetParticipantSub: (id: string, subscribed: boolean) => req(`/api/community/participants/${id}/subscription`, { method: 'POST', body: JSON.stringify({ subscribed }) }),
  engDeleteParticipant: (id: string) => req(`/api/community/participants/${id}`, { method: 'DELETE' }),
  engExportParticipants: (): Promise<any> => req('/api/community/participants-export'),
  engComments: (projectId?: string, status?: string): Promise<any[]> => req(`/api/community/comments${projectId || status ? `?${new URLSearchParams({ ...(projectId ? { projectId } : {}), ...(status ? { status } : {}) }).toString()}` : ''}`),
  /** How many comments the moderation queue really holds, and how many of them are
   *  still waiting on a decision — pending come first in the list, so at the cap
   *  the queue shows all of those and then as many decided ones as fit. */
  engCommentsCount: (projectId?: string, status?: string): Promise<RegisterCount & { pending: number }> => req(`/api/community/comments/count${projectId || status ? `?${new URLSearchParams({ ...(projectId ? { projectId } : {}), ...(status ? { status } : {}) }).toString()}` : ''}`),
  engModerate: (id: string, status: string) => req(`/api/community/comments/${id}/moderate`, { method: 'POST', body: JSON.stringify({ status }) }),

  // ---- People & Payroll: Organisation & Approvals ----------------------------
  orgTree: (): Promise<any> => req('/api/org/tree'),
  orgPositions: (opts: { q?: string; unitId?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); if (opts.q) p.set('q', opts.q); if (opts.unitId) p.set('unitId', opts.unitId);
    const qs = p.toString(); return req(`/api/org/positions${qs ? `?${qs}` : ''}`);
  },
  orgPosition: (id: string): Promise<any> => req(`/api/org/positions/${id}`),
  orgSavePosition: (dto: any) => req('/api/org/positions', { method: 'POST', body: JSON.stringify(dto) }),
  orgPosDocuments: (id: string): Promise<any[]> => req(`/api/org/positions/${id}/documents`),
  orgAddPosDocument: (id: string, dto: any) => req(`/api/org/positions/${id}/documents`, { method: 'POST', body: JSON.stringify(dto) }),
  orgDeleteDocument: (id: string) => req(`/api/org/documents/${id}`, { method: 'DELETE' }),
  orgUnits: (): Promise<any[]> => req('/api/org/units'),
  riskList: (q = ''): Promise<any[]> => req(`/api/risks${q ? `?${q}` : ''}`),
  riskMatrix: (): Promise<any> => req('/api/risks/matrix'),
  riskGet: (id: string): Promise<any> => req(`/api/risks/${id}`),
  riskSave: (dto: any): Promise<any> => req('/api/risks', { method: 'POST', body: JSON.stringify(dto) }),
  riskAddTreatment: (id: string, dto: any) => req(`/api/risks/${id}/treatments`, { method: 'POST', body: JSON.stringify(dto) }),
  riskUpdateTreatment: (tid: string, dto: any) => req(`/api/risks/treatments/${tid}`, { method: 'POST', body: JSON.stringify(dto) }),
  riskReview: (id: string, dto: any) => req(`/api/risks/${id}/review`, { method: 'POST', body: JSON.stringify(dto) }),
  riskClose: (id: string, reason: string) => req(`/api/risks/${id}/close`, { method: 'POST', body: JSON.stringify({ reason }) }),
  riskReopen: (id: string, reason: string) => req(`/api/risks/${id}/reopen`, { method: 'POST', body: JSON.stringify({ reason }) }),
  riskOwners: (): Promise<any[]> => req('/api/risks/owners'),
  riskAppetite: (): Promise<any[]> => req('/api/risks/appetite'),
  riskSaveAppetite: (dto: any) => req('/api/risks/appetite', { method: 'POST', body: JSON.stringify(dto) }),
  orgSaveUnit: (dto: any) => req('/api/org/units', { method: 'POST', body: JSON.stringify(dto) }),
  orgDeleteUnit: (id: string) => req(`/api/org/units/${id}`, { method: 'DELETE' }),
  orgPositionPicker: (): Promise<any[]> => req('/api/org/position-picker'),
  orgPeople: (q?: string): Promise<any[]> => req(`/api/org/people${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  // One employee, and the only route that returns the superannuation fund. It
  // needs people.edit, not the people.view the register runs on, so a caller who
  // can open the staff list may still be refused here. That refusal is expected
  // rather than an error, and the employee drawer treats it as "the fund stays
  // as it is" instead of showing an empty box somebody could save over.
  orgEmployee: (id: string): Promise<OrgEmployeeRecord> => req(`/api/org/employees/${id}`),
  orgSaveEmployee: (dto: any) => req('/api/org/employees', { method: 'POST', body: JSON.stringify(dto) }),
  orgAssignIncumbent: (positionId: string, dto: any) => req(`/api/org/positions/${positionId}/assign`, { method: 'POST', body: JSON.stringify(dto) }),
  orgVacatePosition: (positionId: string, dto: any = {}) => req(`/api/org/positions/${positionId}/vacate`, { method: 'POST', body: JSON.stringify(dto) }),
  orgOffboard: (employeeId: string, dto: any) => req(`/api/org/employees/${employeeId}/offboard`, { method: 'POST', body: JSON.stringify(dto) }),
  orgOffboardingCases: (): Promise<any[]> => req('/api/org/offboarding'),
  orgOffboardingCase: (id: string): Promise<any> => req(`/api/org/offboarding/${id}`),
  orgSetOffboardTask: (taskId: string, done: boolean) => req(`/api/org/offboarding/tasks/${taskId}`, { method: 'POST', body: JSON.stringify({ done }) }),

  approvalsInbox: (opts: { scope?: string; kind?: string; status?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); if (opts.scope) p.set('scope', opts.scope); if (opts.kind) p.set('kind', opts.kind);
    if (opts.status) p.set('status', opts.status);
    const qs = p.toString(); return req(`/api/approvals/inbox${qs ? `?${qs}` : ''}`);
  },
  approvalsSummary: (scope = 'mine'): Promise<any> => req(`/api/approvals/summary?scope=${scope}`),
  approve: (id: string, note?: string) => req(`/api/approvals/${id}/approve`, { method: 'POST', body: JSON.stringify({ note }) }),
  decline: (id: string, note: string) => req(`/api/approvals/${id}/decline`, { method: 'POST', body: JSON.stringify({ note }) }),
  /* The approvals engine (M01 block 2): return for correction, resubmission,
     history, bulk approval, planned delegations, the council's paths. */
  returnApproval: (id: string, note: string) => req(`/api/approvals/${id}/return`, { method: 'POST', body: JSON.stringify({ note }) }),
  withdrawApproval: (id: string, reason: string) => req(`/api/approvals/${id}/withdraw`, { method: 'POST', body: JSON.stringify({ reason }) }),
  heldChange: (kind: string, recordId: string): Promise<any> => req(`/api/approvals/held/${kind}/${recordId}`),
    resubmitApproval: (id: string, note?: string) => req(`/api/approvals/${id}/resubmit`, { method: 'POST', body: JSON.stringify({ note }) }),
  approvalHistory: (id: string): Promise<{ reference: string; events: any[] }> => req(`/api/approvals/${id}/history`),
  bulkApprove: (ids: string[], note?: string): Promise<{ approved: any[]; held: any[] }> => req('/api/approvals/bulk-approve', { method: 'POST', body: JSON.stringify({ ids, note }) }),
  approvalKinds: (): Promise<any[]> => req('/api/approvals/kinds'),
  saveApprovalKind: (dto: any) => req('/api/approvals/kinds', { method: 'POST', body: JSON.stringify(dto) }),
  approvalSettings: (): Promise<any> => req('/api/approvals/settings'),
  saveApprovalSettings: (dto: any) => req('/api/approvals/settings', { method: 'PATCH', body: JSON.stringify(dto) }),
  approvalDelegations: (scope?: string): Promise<any[]> => req(`/api/approvals/delegations${scope ? `?scope=${scope}` : ''}`),
  addApprovalDelegation: (dto: any) => req('/api/approvals/delegations', { method: 'POST', body: JSON.stringify(dto) }),
  runApprovalSweep: (): Promise<{ reminded: number; escalated: number }> => req('/api/approvals/sweep', { method: 'POST', body: '{}' }),
  revokeApprovalDelegation: (id: string) => req(`/api/approvals/delegations/${id}/revoke`, { method: 'POST', body: '{}' }),
  approvalDocuments: (id: string): Promise<any[]> => req(`/api/approvals/${id}/documents`),
  addApprovalDocument: (id: string, dto: any) => req(`/api/approvals/${id}/documents`, { method: 'POST', body: JSON.stringify(dto) }),

  // ---- People & Payroll: Recruitment & Onboarding ----------------------------
  recruitRequisitions: (): Promise<any[]> => req('/api/recruitment/requisitions'),
  recruitRequisition: (id: string): Promise<any> => req(`/api/recruitment/requisitions/${id}`),
  recruitSaveRequisition: (dto: any) => req('/api/recruitment/requisitions', { method: 'POST', body: JSON.stringify(dto) }),
  recruitMoveStage: (appId: string, stage: string) => req(`/api/recruitment/applications/${appId}/stage`, { method: 'POST', body: JSON.stringify({ stage }) }),
  recruitAddApplication: (dto: any) => req('/api/recruitment/applications', { method: 'POST', body: JSON.stringify(dto) }),
  onboardingCreateCase: (dto: any) => req('/api/recruitment/onboarding', { method: 'POST', body: JSON.stringify(dto) }),
  onboardingCases: (): Promise<any[]> => req('/api/recruitment/onboarding'),
  onboardingCase: (id: string): Promise<any> => req(`/api/recruitment/onboarding/${id}`),
  onboardingSetTask: (taskId: string, status: string) => req(`/api/recruitment/onboarding/tasks/${taskId}`, { method: 'POST', body: JSON.stringify({ status }) }),
  recruitLetterTemplates: (): Promise<any[]> => req('/api/recruitment/letter-templates'),
  recruitSaveLetterTemplate: (dto: any) => req('/api/recruitment/letter-templates', { method: 'POST', body: JSON.stringify(dto) }),
  recruitLetters: (appId: string): Promise<any[]> => req(`/api/recruitment/applications/${appId}/letters`),
  recruitGenerateLetter: (appId: string, dto: any): Promise<any> => req(`/api/recruitment/applications/${appId}/letters`, { method: 'POST', body: JSON.stringify(dto) }),
  recruitLetterHtml: (id: string): Promise<string> => fetchText(`/api/recruitment/letters/${id}/print`),
  recruitSendLetter: (id: string): Promise<any> => req(`/api/recruitment/letters/${id}/send`, { method: 'POST', body: '{}' }),
  recruitLetterResponse: (id: string, response: string) => req(`/api/recruitment/letters/${id}/response`, { method: 'POST', body: JSON.stringify({ response }) }),
  recruitInviteNewStarter: (caseId: string): Promise<any> => req(`/api/recruitment/onboarding/${caseId}/new-starter-invite`, { method: 'POST', body: '{}' }),
  recruitNewStarter: (caseId: string): Promise<any> => req(`/api/recruitment/onboarding/${caseId}/new-starter`),
  recruitApplyNewStarter: (caseId: string): Promise<any> => req(`/api/recruitment/onboarding/${caseId}/new-starter/apply`, { method: 'POST', body: '{}' }),

  // ---- People & Payroll: HR Forms --------------------------------------------
  hrFormTypes: (): Promise<any[]> => req('/api/hrforms/types'),
  hrFormSaveType: (dto: any) => req('/api/hrforms/types', { method: 'POST', body: JSON.stringify(dto) }),
  hrFormDeleteType: (id: string) => req(`/api/hrforms/types/${id}`, { method: 'DELETE' }),
  hrFormSubmissions: (opts: { scope?: string } = {}): Promise<any[]> => req(`/api/hrforms/submissions${opts.scope ? `?scope=${opts.scope}` : ''}`),
  hrFormSubmission: (id: string): Promise<any> => req(`/api/hrforms/submissions/${id}`),
  hrFormSubmit: (dto: any) => req('/api/hrforms/submissions', { method: 'POST', body: JSON.stringify(dto) }),

  // ---- People & Payroll: Performance -----------------------------------------
  perfCycles: (): Promise<any[]> => req('/api/performance/cycles'),
  perfCreateCycle: (dto: any) => req('/api/performance/cycles', { method: 'POST', body: JSON.stringify(dto) }),
  perfCreateReview: (dto: any) => req('/api/performance/reviews', { method: 'POST', body: JSON.stringify(dto) }),
  perfSaveCapability: (id: string, dto: any) => req(`/api/performance/reviews/${id}/capabilities`, { method: 'POST', body: JSON.stringify(dto) }),
  perfReviews: (): Promise<any[]> => req('/api/performance/reviews'),
  perfReview: (id: string): Promise<any> => req(`/api/performance/reviews/${id}`),
  perfSaveReview: (id: string, dto: any) => req(`/api/performance/reviews/${id}`, { method: 'POST', body: JSON.stringify(dto) }),
  perfSaveGoal: (id: string, dto: any) => req(`/api/performance/reviews/${id}/goals`, { method: 'POST', body: JSON.stringify(dto) }),
  perfSign: (id: string, who: string) => req(`/api/performance/reviews/${id}/sign`, { method: 'POST', body: JSON.stringify({ who }) }),

  // ---- People & Payroll: Salary Reviews --------------------------------------
  salaryRounds: (): Promise<any[]> => req('/api/salary/rounds'),
  salaryCreateRound: (dto: any) => req('/api/salary/rounds', { method: 'POST', body: JSON.stringify(dto) }),
  salaryRound: (id: string): Promise<any> => req(`/api/salary/rounds/${id}`),
  salarySaveLine: (id: string, lineId: string, dto: any) => req(`/api/salary/rounds/${id}/lines/${lineId}`, { method: 'POST', body: JSON.stringify(dto) }),
  salarySubmitRound: (id: string) => req(`/api/salary/rounds/${id}/submit`, { method: 'POST', body: JSON.stringify({}) }),

  // ---- People & Payroll: WHS --------------------------------------------------
  whsIncidents: (): Promise<any[]> => req('/api/whs/incidents'),
  whsIncident: (id: string): Promise<any> => req(`/api/whs/incidents/${id}`),
  whsCreateIncident: (dto: any) => req('/api/whs/incidents', { method: 'POST', body: JSON.stringify(dto) }),
  whsAddAction: (id: string, dto: any) => req(`/api/whs/incidents/${id}/actions`, { method: 'POST', body: JSON.stringify(dto) }),
  whsSetStatus: (id: string, status: string) => req(`/api/whs/incidents/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  whsAddDocument: (id: string, dto: any) => req(`/api/whs/incidents/${id}/documents`, { method: 'POST', body: JSON.stringify(dto) }),

  // ---- People & Payroll: Time & Attendance -----------------------------------
  timeSheets: (scope = 'mine'): Promise<any[]> => req(`/api/time/timesheets?scope=${scope}`),
  timeSheet: (id: string): Promise<any> => req(`/api/time/timesheets/${id}`),
  timeCreate: (dto: any) => req('/api/time/timesheets', { method: 'POST', body: JSON.stringify(dto) }),
  timePrefill: (id: string, from: string) => req(`/api/time/timesheets/${id}/prefill`, { method: 'POST', body: JSON.stringify({ from }) }),
  timeSaveTemplate: (id: string) => req(`/api/time/timesheets/${id}/save-template`, { method: 'POST' }),
  timeChecks: (id: string): Promise<any> => req(`/api/time/timesheets/${id}/checks`),
  timeChecksConfig: (): Promise<any[]> => req('/api/time/checks'),
  timeSaveCheck: (code: string, b: any) => req(`/api/time/checks/${code}`, { method: 'PUT', body: JSON.stringify(b) }),
  timeSaveEntry: (id: string, dto: any) => req(`/api/time/timesheets/${id}/entries`, { method: 'POST', body: JSON.stringify(dto) }),
  timeDeleteEntry: (id: string, entryId: string) => req(`/api/time/timesheets/${id}/entries/${entryId}`, { method: 'DELETE' }),
  timeSubmit: (id: string) => req(`/api/time/timesheets/${id}/submit`, { method: 'POST', body: JSON.stringify({}) }),
  timeAddDocument: (id: string, dto: any) => req(`/api/time/timesheets/${id}/documents`, { method: 'POST', body: JSON.stringify(dto) }),

  // ---- People & Payroll: Payroll (Award interpretation) ----------------------
  payAwardRules: (): Promise<any> => req('/api/payroll/award-rules'),
  paySaveAwardRule: (dto: any) => req('/api/payroll/award-rules', { method: 'POST', body: JSON.stringify(dto) }),
  payDeleteAwardRule: (id: string) => req(`/api/payroll/award-rules/${id}`, { method: 'DELETE' }),
  payRuns: (): Promise<any[]> => req('/api/payroll/runs'),
  payCreateRun: (dto: any) => req('/api/payroll/runs', { method: 'POST', body: JSON.stringify(dto) }),
  payDeleteRun: (id: string) => req(`/api/payroll/runs/${id}`, { method: 'DELETE' }),
  payRun: (id: string): Promise<any> => req(`/api/payroll/runs/${id}`),
  payslip: (id: string, employeeId: string): Promise<any> => req(`/api/payroll/runs/${id}/payslip/${employeeId}`),
  payApprove: (id: string) => req(`/api/payroll/runs/${id}/approve`, { method: 'POST', body: JSON.stringify({}) }),
  /* PAID is a separate act from APPROVED, on a separate day, and it raises its
     own journal clearing net wages payable to cash at bank. A council's bank
     reconciliation depends on the difference between the two. */
  payMarkPaid: (id: string, dto: { paymentDate?: string } = {}) =>
    req(`/api/payroll/runs/${id}/paid`, { method: 'POST', body: JSON.stringify(dto) }),
  /* THE BANK FILE, fetched as text and saved by the browser. It is not a JSON
     route: the body IS the file the bank reads, so a refusal comes back as JSON
     and is unpacked here into the same message any other call would throw. */
  payAbaFile: async (id: string): Promise<{ fileName: string; text: string }> => {
    const res = await fetch(`${API_BASE}/api/payroll/runs/${id}/aba`, {
      headers: { 'X-Council-Code': COUNCIL, ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) },
    });
    if (!res.ok) {
      let m = `The bank file could not be produced (${res.status}).`;
      try { const j = await res.json(); m = j?.message || m; } catch { /* not JSON — keep the status line */ }
      throw new Error(Array.isArray(m) ? m.join(' ') : String(m));
    }
    const cd = res.headers.get('Content-Disposition') || '';
    const named = /filename="?([^";]+)"?/.exec(cd)?.[1];
    return { fileName: named || `payroll-${id}.aba`, text: await res.text() };
  },
  payDeductionTypes: (): Promise<any[]> => req('/api/payroll/deduction-types'),
  payEmployeeDeductions: (employeeId: string): Promise<any[]> => req(`/api/payroll/deductions/${employeeId}`),
  paySaveDeduction: (dto: any) => req('/api/payroll/deductions', { method: 'POST', body: JSON.stringify(dto) }),
  payEndDeduction: (id: string, dto: { endDate?: string } = {}) =>
    req(`/api/payroll/deductions/${id}/end`, { method: 'POST', body: JSON.stringify(dto) }),

  // ---- People & Payroll: establishment, leave and the other structures ------
  /* The three reports a council asks for by name. `asAt` is on establishment
     because a position funded out of a one-year grant is establishment this
     year and not next, and next year's budget is built by asking the question
     about a future date. */
  peopleEstablishment: (opts: { asAt?: string; structureId?: string } = {}): Promise<any> => {
    const p = new URLSearchParams();
    if (opts.asAt) p.set('asAt', opts.asAt);
    if (opts.structureId) p.set('structureId', opts.structureId);
    return req(`/api/people/establishment${p.toString() ? `?${p}` : ''}`);
  },
  peopleLeaveAnalysis: (opts: { from?: string; to?: string; excessiveHours?: number; structureId?: string } = {}): Promise<any> => {
    const p = new URLSearchParams();
    if (opts.from) p.set('from', opts.from);
    if (opts.to) p.set('to', opts.to);
    if (opts.excessiveHours != null) p.set('excessiveHours', String(opts.excessiveHours));
    if (opts.structureId) p.set('structureId', opts.structureId);
    return req(`/api/people/leave/analysis${p.toString() ? `?${p}` : ''}`);
  },
  leaveTypes: (): Promise<any[]> => req('/api/people/leave/types'),
  leaveBalances: (employeeId: string): Promise<any[]> => req(`/api/people/leave/balances/${employeeId}`),
  leaveMovements: (employeeId: string, leaveTypeId?: string): Promise<any[]> =>
    req(`/api/people/leave/movements/${employeeId}${leaveTypeId ? `?leaveTypeId=${encodeURIComponent(leaveTypeId)}` : ''}`),
  leaveRequests: (opts: { employeeId?: string; status?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    if (opts.employeeId) p.set('employeeId', opts.employeeId);
    if (opts.status) p.set('status', opts.status);
    return req(`/api/people/leave/requests${p.toString() ? `?${p}` : ''}`);
  },
  leaveSaveRequest: (dto: any) => req('/api/people/leave/requests', { method: 'POST', body: JSON.stringify(dto) }),
  leaveCalendar: (q: Record<string, string>): Promise<any> => req(`/api/people/leave/calendar?${new URLSearchParams(Object.entries(q).filter(([, v]) => v)).toString()}`),
  leaveSaveType: (b: any) => req('/api/people/leave/types', { method: 'POST', body: JSON.stringify(b) }),
  leaveEvidence: (id: string): Promise<any[]> => req(`/api/people/leave/requests/${id}/evidence`),
  leaveAddEvidence: (id: string, b: any) => req(`/api/people/leave/requests/${id}/evidence`, { method: 'POST', body: JSON.stringify(b) }),
  leaveAmend: (id: string, b: any) => req(`/api/people/leave/requests/${id}/amend`, { method: 'POST', body: JSON.stringify(b) }),
  leaveAmendments: (id: string): Promise<any[]> => req(`/api/people/leave/requests/${id}/amendments`),
  leaveDecide: (id: string, dto: any) => req(`/api/people/leave/requests/${id}/decide`, { method: 'POST', body: JSON.stringify(dto) }),
  leaveCancel: (id: string, reason?: string) => req(`/api/people/leave/requests/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }),
  leaveOpening: (dto: any) => req('/api/people/leave/opening', { method: 'POST', body: JSON.stringify(dto) }),
  leaveAdjust: (dto: any) => req('/api/people/leave/adjust', { method: 'POST', body: JSON.stringify(dto) }),
  leaveAccrue: (period: string) => req('/api/people/leave/accrue', { method: 'POST', body: JSON.stringify({ period }) }),

  orgStructures: (): Promise<any[]> => req('/api/org/structures'),
  orgStructureUsage: (): Promise<{ operationalId: string | null; areas: Array<{ key: string; label: string; detail: string; structureId: string | null }> }> => req('/api/org/structures/usage'),
  orgSaveStructureUsage: (b: { key: string; structureId: string | null }): Promise<any> => req('/api/org/structures/usage', { method: 'POST', body: JSON.stringify(b) }),
  orgStructureTree: (id: string): Promise<any> => req(`/api/org/structures/${id}/tree`),
  orgStructurePlacements: (id: string): Promise<any[]> => req(`/api/org/structures/${id}/placements`),
  orgSaveStructure: (dto: any) => req('/api/org/structures', { method: 'POST', body: JSON.stringify(dto) }),
  orgPlace: (dto: any) => req('/api/org/structures/placements', { method: 'POST', body: JSON.stringify(dto) }),
  orgUnplace: (id: string) => req(`/api/org/structures/placements/${id}`, { method: 'DELETE' }),

  // ---- People & Payroll: Single Touch Payroll (STP Phase 2) ------------------
  stpPayer: (): Promise<any> => req('/api/stp/payer'),
  /* Lodging through to the ATO over SBR (WP08.03). */
  stpSbrSettings: (): Promise<any> => req('/api/stp/sbr/settings'),
  stpSaveSbrSettings: (dto: any): Promise<any> => req('/api/stp/sbr/settings', { method: 'POST', body: JSON.stringify(dto) }),
  stpLodgeToAto: (id: string, dto: any): Promise<any> => req(`/api/stp/events/${id}/lodge-to-ato`, { method: 'POST', body: JSON.stringify(dto) }),
  stpLodgements: (id: string): Promise<any[]> => req(`/api/stp/events/${id}/lodgements`),
  stpRetryLodgement: (id: string): Promise<any> => req(`/api/stp/lodgements/${id}/retry`, { method: 'POST', body: JSON.stringify({}) }),
  stpEvents: (): Promise<any[]> => req('/api/stp/events'),
  stpEvent: (id: string): Promise<any> => req(`/api/stp/events/${id}`),
  stpPayload: (id: string): Promise<any> => req(`/api/stp/events/${id}/payload`),
  stpPreview: (payRunId: string): Promise<any> => req(`/api/stp/runs/${payRunId}/preview`),
  stpPrepare: (payRunId: string) => req(`/api/stp/runs/${payRunId}/prepare`, { method: 'POST', body: JSON.stringify({}) }),
  /** The figures as a CSV the officer hands to their agent or keys into ATO Online. */
  stpWorksheet: (id: string): Promise<StpWorksheet> => req(`/api/stp/events/${id}/worksheet`),
  /**
   * Records that the COUNCIL lodged, through its own channel. There is no
   * `stpLodge` any more and there must not be one: LGERP does not transmit to
   * the ATO, and the route it replaced set a status of 'lodged' with an
   * identifier this product invented. See apps/api/src/stp/stp.service.ts.
   */
  stpRecordLodgement: (id: string, dto: StpLodgementRecord) =>
    req(`/api/stp/events/${id}/record-lodgement`, { method: 'POST', body: JSON.stringify(dto) }),
  stpFinalise: (financialYear: string) => req('/api/stp/finalise', { method: 'POST', body: JSON.stringify({ financialYear }) }),

  // ---- People & Payroll: Rostering / scheduling ------------------------------
  rosterWeek: (weekStart?: string, unitId?: string): Promise<any> => {
    const p = new URLSearchParams();
    if (weekStart) p.set('weekStart', weekStart);
    if (unitId) p.set('unitId', unitId);
    const qs = p.toString();
    return req(`/api/roster/week${qs ? `?${qs}` : ''}`);
  },
  rosterSaveShift: (dto: any) => req('/api/roster/shifts', { method: 'POST', body: JSON.stringify(dto) }),
  rosterDeleteShift: (id: string) => req(`/api/roster/shifts/${id}`, { method: 'DELETE' }),
  rosterPatterns: (): Promise<any[]> => req('/api/roster/patterns'),
  rosterSavePattern: (b: any) => req('/api/roster/patterns', { method: 'POST', body: JSON.stringify(b) }),
  rosterApplyPattern: (id: string, b: any) => req(`/api/roster/patterns/${id}/apply`, { method: 'POST', body: JSON.stringify(b) }),
  rosterAvailability: (employeeId?: string): Promise<any[]> => req(`/api/roster/availability${employeeId ? `?employeeId=${employeeId}` : ''}`),
  rosterSaveAvailability: (b: any) => req('/api/roster/availability', { method: 'POST', body: JSON.stringify(b) }),
  rosterRemoveAvailability: (id: string) => req(`/api/roster/availability/${id}`, { method: 'DELETE' }),
  rosterRules: (): Promise<any[]> => req('/api/roster/rules'),
  rosterSaveRule: (code: string, b: any) => req(`/api/roster/rules/${code}`, { method: 'POST', body: JSON.stringify(b) }),
  rosterChecks: (weekStart: string, unitId?: string): Promise<any> => req(`/api/roster/checks?weekStart=${weekStart}${unitId ? `&unitId=${unitId}` : ''}`),
  rosterPublishWeek: (weekStart: string, unitId?: string) => req('/api/roster/publish', { method: 'POST', body: JSON.stringify({ weekStart, unitId }) }),
  rosterMyShifts: (from?: string, to?: string): Promise<any> => {
    const p = new URLSearchParams();
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    const qs = p.toString();
    return req(`/api/roster/my-shifts${qs ? `?${qs}` : ''}`);
  },

  // ---- My Workspace (employee self-service portal) ---------------------------
  meProfile: (): Promise<any> => req('/api/me/profile'),
  mePoolAvailable: (startsAt: string, endsAt: string): Promise<any> => req(`/api/me/pool-vehicles?startsAt=${encodeURIComponent(startsAt)}&endsAt=${encodeURIComponent(endsAt)}`),
  mePoolBookings: (): Promise<any[]> => req('/api/me/pool-vehicles/bookings'),
  mePoolBook: (dto: any): Promise<any> => req('/api/me/pool-vehicles/bookings', { method: 'POST', body: JSON.stringify(dto) }),
  mePoolAction: (id: string, action: 'cancel' | 'collect' | 'return', dto: any): Promise<any> => req(`/api/me/pool-vehicles/bookings/${id}/${action}`, { method: 'POST', body: JSON.stringify(dto) }),
  poolFleetBookings: (): Promise<any[]> => req('/api/pool-vehicles/bookings'),
  poolSetVehicle: (plantId: string, isPoolVehicle: boolean) => req(`/api/pool-vehicles/vehicles/${plantId}`, { method: 'POST', body: JSON.stringify({ isPoolVehicle }) }),
  rangerFieldOffences: (): Promise<any[]> => req('/api/ranger/field/offences'),
  rangerFieldNotice: (dto: any): Promise<any> => req('/api/ranger/field/notice', { method: 'POST', body: JSON.stringify(dto) }),
  rangerFieldReport: (dto: any): Promise<any> => req('/api/ranger/field/report', { method: 'POST', body: JSON.stringify(dto) }),
  meFieldToday: (date?: string): Promise<any> => req(`/api/me/field/today${date ? `?date=${date}` : ''}`),
  meFieldClock: (dto: any): Promise<any> => req('/api/me/field/clock', { method: 'POST', body: JSON.stringify(dto) }),
  meFieldEntry: (dto: any): Promise<any> => req('/api/me/field/entry', { method: 'POST', body: JSON.stringify(dto) }),
  meColleagues: (): Promise<any[]> => req('/api/me/colleagues'),
  meSetActing: (dto: any) => req('/api/me/acting', { method: 'POST', body: JSON.stringify(dto) }),
  // public holidays (System Configuration). Computed from the statutory rules on
  // the server — see apps/api/src/public-holidays/holiday-rules.ts — so the
  // client only ever asks for a state and a year.
  publicHolidays: (q: { year?: number | string; jurisdiction?: string } = {}): Promise<any> =>
    req(`/api/public-holidays?year=${encodeURIComponent(String(q.year ?? ''))}&jurisdiction=${encodeURIComponent(q.jurisdiction ?? '')}`),
  publicHolidayPreview: (q: { year?: number | string; jurisdiction?: string } = {}): Promise<any> =>
    req(`/api/public-holidays/preview?year=${encodeURIComponent(String(q.year ?? ''))}&jurisdiction=${encodeURIComponent(q.jurisdiction ?? '')}`),
  recomputePublicHolidays: (dto: any = {}) => req('/api/public-holidays/recompute', { method: 'POST', body: JSON.stringify(dto) }),
  savePublicHoliday: (dto: any) => req('/api/public-holidays', { method: 'POST', body: JSON.stringify(dto) }),
  setPublicHolidayObserved: (id: string, isObserved: boolean) =>
    req(`/api/public-holidays/${id}/observed`, { method: 'POST', body: JSON.stringify({ isObserved }) }),
  deletePublicHoliday: (id: string) => req(`/api/public-holidays/${id}`, { method: 'DELETE' }),
  holidaySyncSettings: (): Promise<any> => req('/api/public-holidays/sync/settings'),
  saveHolidaySyncSettings: (dto: any) => req('/api/public-holidays/sync/settings', { method: 'POST', body: JSON.stringify(dto) }),
  runHolidaySync: () => req('/api/public-holidays/sync/run', { method: 'POST' }),
  importPublicHolidayCsv: (csv: string) => req('/api/public-holidays/sync/import', { method: 'POST', body: JSON.stringify({ csv }) }),

  // ---- Records & classification (Administration) ---------------------------
  // The capture position plus the classification map, in one call: the screen
  // draws four numbers and a register from it and a second round trip would only
  // make them disagree with each other.
  recordsPosition: (): Promise<any> => req('/api/records/position'),
  saveRecordClass: (dto: any) => req('/api/records/class-map', { method: 'POST', body: JSON.stringify(dto) }),
  deleteRecordClass: (id: string) => req(`/api/records/class-map/${id}`, { method: 'DELETE' }),
  reclassifyRecords: (dto: any = {}) => req('/api/records/reclassify', { method: 'POST', body: JSON.stringify(dto) }),
  startRecordsBackfill: () => req('/api/records/backfill', { method: 'POST' }),

  // ---- Disposal authorities, sentencing and resentencing (Administration) ---
  // The authorities, their load state, where the council's records are up to and
  // the two vocabularies, in one call — for the same reason recordsPosition is
  // one call: a screen whose numbers arrive in four round trips is a screen
  // whose numbers disagree with each other while it loads.
  disposalPosition: (): Promise<any> => req('/api/disposal/position'),
  disposalAuthorities: (): Promise<any[]> => req('/api/disposal/authorities'),
  saveDisposalAuthority: (dto: any) => req('/api/disposal/authorities', { method: 'POST', body: JSON.stringify(dto) }),
  deleteDisposalAuthority: (id: string) => req(`/api/disposal/authorities/${id}`, { method: 'DELETE' }),
  disposalClasses: (authorityId?: string): Promise<any[]> =>
    req(`/api/disposal/classes${authorityId ? `?authorityId=${encodeURIComponent(authorityId)}` : ''}`),
  saveDisposalClass: (dto: any) => req('/api/disposal/classes', { method: 'POST', body: JSON.stringify(dto) }),
  deleteDisposalClass: (id: string) => req(`/api/disposal/classes/${id}`, { method: 'DELETE' }),
  /** The rule a class being edited would carry, as a sentence. Writes nothing —
   *  the editor asks for it rather than composing a retention sentence of its
   *  own, because there is exactly one composer of one in this product. */
  describeDisposalClass: (dto: any): Promise<any> =>
    req('/api/disposal/classes/describe', { method: 'POST', body: JSON.stringify(dto) }),
  /* LOADING A PUBLISHED AUTHORITY, IN TWO STEPS THAT RUN THE SAME CODE.
   * The preview executes the load and then rolls the transaction back, so what a
   * records officer is shown is what will happen — and a preview cannot create
   * an authority, write a class or unblock disposal. */
  previewAuthorityFile: (fileName: string, content: string): Promise<any> =>
    req('/api/disposal/authority-file/preview', { method: 'POST', body: JSON.stringify({ fileName, content }) }),
  loadAuthorityFile: (fileName: string, content: string): Promise<any> =>
    req('/api/disposal/authority-file/load', { method: 'POST', body: JSON.stringify({ fileName, content }) }),
  disposalTriggers: (): Promise<any[]> => req('/api/disposal/triggers'),
  startDisposalSentencing: () => req('/api/disposal/sentence/bulk', { method: 'POST' }),
  /* RUN ONE PASS NOW, AND SAY HOW MANY IT SENTENCED.
   *
   * `sentence/bulk` above puts a pass on the QUEUE, which is right for four
   * hundred thousand documents and useless as an answer to "I have just finished
   * mapping, has it taken": it comes back before anything has been sentenced,
   * and on a single-machine install whose worker somebody stopped it never
   * happens at all. This one runs the pass in the request and answers with the
   * count, which is the number a records officer is actually asking for.
   *
   * The server caps `limit` at 5,000 and defaults to 500, so a large holding
   * takes several presses. The screen says so rather than implying one press
   * finished the job. */
  runSentencingPass: (limit?: number): Promise<{ sentenced: number; batch: number }> =>
    req(`/api/disposal/sentence/pass${limit ? `?limit=${encodeURIComponent(String(limit))}` : ''}`, { method: 'POST' }),
  disposalReview: (): Promise<any> => req('/api/disposal/review'),

  /* ---- RECORDING THE EVENT A RETENTION RUNS FROM --------------------------
   *
   * The endpoint behind these has existed since migration 0220 and nothing in
   * the product called it: there was no wrapper here, no action on the due list
   * and no control on the panel that sits on a record. 900 shipped destroy
   * classes are active and 420 of them can only ever fall due because a person
   * writes down a date, so a council with no EDRMS could not dispose of a
   * planning document, a rates notice, a property file or a personnel file at
   * all. These four are that gap closed.
   *
   * `seq` says WHICH trigger of the class the date belongs to. It is a separate
   * argument rather than a field inside a blob because a class may run from two
   * or three dates and the server refuses one that does not name its leg: a
   * termination date written into the date-of-birth leg is a due date eighteen
   * years early with nothing on any screen to show it.
   */
  recordSentenceFor: (table: string, column: string, rowId: string): Promise<any> =>
    req(`/api/disposal/sentence/${encodeURIComponent(table)}/${encodeURIComponent(column)}/${encodeURIComponent(rowId)}`),
  /** What recording that date would do. Writes nothing: the due date comes back
   *  from the same assembly the save uses, because a second opinion about when a
   *  record falls due is how one of them ends up a year short. */
  previewTriggerDate: (table: string, column: string, rowId: string,
                       dto: { seq?: number | null; triggerDate: string | null }): Promise<any> =>
    req(`/api/disposal/trigger-date/${encodeURIComponent(table)}/${encodeURIComponent(column)}/${encodeURIComponent(rowId)}/preview`,
        { method: 'POST', body: JSON.stringify(dto) }),
  /** The event happened, and this is when. `triggerDate: null` clears the leg,
   *  and since migration 0244 it STAYS cleared across a recompute. */
  recordTriggerDate: (table: string, column: string, rowId: string,
                      dto: { seq?: number | null; triggerDate: string | null; note?: string | null }): Promise<any> =>
    req(`/api/disposal/trigger-date/${encodeURIComponent(table)}/${encodeURIComponent(column)}/${encodeURIComponent(rowId)}`,
        { method: 'POST', body: JSON.stringify(dto) }),
  /** The review decision, on a class where no date falls due on its own.
   *  `confirmShorter` rides inside the dto because the server has already
   *  ANSWERED with the shortening in words. It is the reply to a question the
   *  officer was shown, not a flag somebody could set without seeing one. */
  recordReviewDecision: (table: string, column: string, rowId: string,
                         dto: { dueOn: string | null; reason?: string | null; confirmShorter?: boolean }): Promise<any> =>
    req(`/api/disposal/review-decision/${encodeURIComponent(table)}/${encodeURIComponent(column)}/${encodeURIComponent(rowId)}`,
        { method: 'POST', body: JSON.stringify(dto) }),
  disposalClassMap: (from?: string): Promise<any[]> =>
    req(`/api/disposal/class-map${from ? `?from=${encodeURIComponent(from)}` : ''}`),
  disposalResentencePreview: (from: string): Promise<any> =>
    req(`/api/disposal/resentence/preview?from=${encodeURIComponent(from)}`),
  // `confirmShorter` is the whole control on a resentence: without it, only the
  // classes that keep records the same length or longer move. It is a separate
  // argument rather than a field inside a blob so a caller cannot pass it by
  // accident along with everything else on a form.
  disposalResentence: (fromAuthority: string, confirmShorter: boolean) =>
    req('/api/disposal/resentence', { method: 'POST', body: JSON.stringify({ fromAuthority, confirmShorter }) }),

  // ---- Record type -> classification / schedule / EDRMS record type ---------
  // The decision a council really makes: "a Development Application files at
  // 450.12.01 and is sentenced under FA450-12.01", set once on the type and
  // inherited by every document filed against it. See db/migrations/0219 and 0222.
  typeMappingOverview: (): Promise<any> => req('/api/disposal/mapping/overview'),
  // THE RECORDS STEP OF "SET UP YOUR COUNCIL": the same facts as the overview,
  // plus the authorities that mapping depends on, plus how many stored documents
  // each unmapped type is leaving unsentenced today — ordered by weight, so the
  // type carrying forty thousand records is worked before the one carrying two.
  // A READ. The step SAVES through saveTypeMapping like every other screen:
  // there is exactly one mapping path, with one shortening gate on it.
  recordsCutover: (): Promise<any> => req('/api/disposal/mapping/cutover'),
  typeMappings: (entity?: string): Promise<any[]> =>
    req(`/api/disposal/mapping${entity ? `?entity=${encodeURIComponent(entity)}` : ''}`),
  typeMappingFor: (entity: string, type?: string | null): Promise<any> =>
    req(`/api/disposal/mapping/type?entity=${encodeURIComponent(entity)}${type ? `&type=${encodeURIComponent(type)}` : ''}`),
  // WHICH AUTHORITIES THERE ARE, WHICH ONE SUITS THIS KIND OF RECORD, AND WHERE
  // THE BROWSE OPENS — the first call the chooser makes, before anything is
  // typed. Browsing the scheme is the primary path and searching is the
  // secondary one, because a free-text search over 1,472 classifications used to
  // answer "Abandoned Vehicles" with the council's own fleet register. See
  // db/migrations/0229.
  classificationScheme: (opts: { entityCode?: string; register?: string } = {}): Promise<any> => {
    const p = new URLSearchParams();
    if (opts.entityCode) p.set('entityCode', opts.entityCode);
    if (opts.register) p.set('register', opts.register);
    return req(`/api/disposal/mapping/scheme${p.toString() ? `?${p}` : ''}`);
  },
  // The type-ahead AND the tree, from one endpoint: two would be two orderings
  // and two definitions of what a council may choose. `entityCode` / `register`
  // say what is being classified, and rank the authorities accordingly.
  classifications: (opts: { q?: string; parent?: string; roots?: boolean; authorityId?: string; limit?: number; entityCode?: string; register?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    if (opts.q) p.set('q', opts.q);
    if (opts.parent) p.set('parent', opts.parent);
    if (opts.roots) p.set('roots', '1');
    if (opts.authorityId) p.set('authorityId', opts.authorityId);
    if (opts.limit) p.set('limit', String(opts.limit));
    if (opts.entityCode) p.set('entityCode', opts.entityCode);
    if (opts.register) p.set('register', opts.register);
    return req(`/api/disposal/mapping/classifications${p.toString() ? `?${p}` : ''}`);
  },
  // The join walked the OTHER way: which places in the scheme file to this
  // schedule class. Returns the list, not an answer — where several do, which
  // one a council files a kind of record under is a filing decision and the
  // screen asks rather than picking the first one.
  classificationsForClass: (classId: string): Promise<any[]> =>
    req(`/api/disposal/mapping/classifications/for-class?classId=${encodeURIComponent(classId)}`),
  // The retention schedule, searched on the SERVER. It replaced a <select>
  // carrying all 1,491 classes — the whole of every authority the council had
  // loaded, shipped to the browser so it could be scrolled.
  scheduleClasses: (opts: { q?: string; limit?: number } = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    if (opts.q) p.set('q', opts.q);
    if (opts.limit) p.set('limit', String(opts.limit));
    return req(`/api/disposal/mapping/schedule-classes${p.toString() ? `?${p}` : ''}`);
  },
  // What would happen. Writes nothing — not to a record, and not to the mapping.
  previewTypeMapping: (dto: any): Promise<any> =>
    req('/api/disposal/mapping/preview', { method: 'POST', body: JSON.stringify(dto) }),
  // `confirmShorter` rides inside the dto here (unlike the resentence call
  // above) because the screen has already SHOWN the preview that names the
  // shortening: it is the answer to a question the user was asked, not a flag
  // somebody could set without seeing one. Without it the server writes nothing
  // at all — neither the mapping nor a single sentence — and returns the preview.
  saveTypeMapping: (dto: any): Promise<any> =>
    req('/api/disposal/mapping', { method: 'POST', body: JSON.stringify(dto) }),
  deleteTypeMapping: (id: string) => req(`/api/disposal/mapping/${id}`, { method: 'DELETE' }),

  // ---- What ONE record is filed as, on the record's own screen -------------
  // The mapping was already right and completely invisible: a records officer
  // opening a development application had nothing anywhere on it saying what the
  // file is classified as or how long it is kept, because the only screen that
  // showed it was the type-configuration screen in Administration. These three
  // put it on the record.
  //
  // `register` is folded server-side ('da' and 'planning_application' are the
  // same register), so a caller does not have to know which spelling a module
  // happens to use.
  recordSentence: (register: string, recordId: string): Promise<any> =>
    req(`/api/disposal/record/${encodeURIComponent(register)}/${encodeURIComponent(recordId)}`),
  // Every records register, its route to a mapping, and what its documents are
  // doing — the list that cannot go short, because it is derived from the blob
  // columns rather than typed out.
  disposalRegisters: (): Promise<any> => req('/api/disposal/registers'),
  // One document filed somewhere else, on purpose. `confirmShorter` rides inside
  // the dto because the server has already ANSWERED with the shortening in words
  // — it is the reply to a question the user was shown, not a flag somebody could
  // set without seeing one. Without it the server writes nothing at all.
  overrideDocumentClass: (table: string, column: string, rowId: string, dto: any): Promise<any> =>
    req(`/api/disposal/record-document/${encodeURIComponent(table)}/${encodeURIComponent(column)}/${encodeURIComponent(rowId)}/override`,
        { method: 'POST', body: JSON.stringify(dto) }),
  // …and back to whatever the record's mapping says. It has to exist: a mapping
  // change deliberately does NOT move a manual sentence, so "map it again" would
  // not undo an override made by mistake.
  inheritDocumentClass: (table: string, column: string, rowId: string): Promise<any> =>
    req(`/api/disposal/record-document/${encodeURIComponent(table)}/${encodeURIComponent(column)}/${encodeURIComponent(rowId)}/inherit`,
        { method: 'POST' }),

  // ---- THE FILE -------------------------------------------------------------
  // Everything on a record's file: attached to the record itself, and to anything
  // raised under it — the referral response, the submission, the inspection
  // report. One call, whatever the file holds; the walk and the join happen in
  // the database (records.file_members, migration 0227), because a DA with three
  // hundred documents must not be three hundred requests.
  //
  // `part` narrows to one kind of thing that raised a document, `classId` to one
  // disposal class, and `q` searches WITHIN the file — which is the thing a
  // council with no EDRMS otherwise cannot do at all.
  recordFile: (register: string, recordId: string,
               opts: { part?: string | null; classId?: string | null; q?: string | null } = {}): Promise<any> => {
    const p = new URLSearchParams();
    if (opts.part) p.set('part', opts.part);
    if (opts.classId) p.set('classId', opts.classId);
    if (opts.q) p.set('q', opts.q);
    const qs = p.toString();
    return req(`/api/records/file/${encodeURIComponent(register)}/${encodeURIComponent(recordId)}${qs ? `?${qs}` : ''}`);
  },
  // The route that serves one document's bytes, as the API named it. The path
  // comes back on the row rather than being composed here: six blob tables are
  // served by six different controllers, and a map of them written on the screen
  // would leave the seventh as a file with no way to open it.
  fileDocumentUrl: (path: string) => withToken(`${API_BASE}${path}`),

  meSummary: (): Promise<any> => req('/api/me/summary'),
  mePayslips: (): Promise<any> => req('/api/me/payslips'),
  mePayslipPortal: (): Promise<any> => req('/api/me/payslip-portal'),
  meLeave: (): Promise<any> => req('/api/me/leave'),
  meLeaveProjection: (leaveTypeId: string, date: string): Promise<any> => req(`/api/me/leave/projection?leaveTypeId=${encodeURIComponent(leaveTypeId)}&date=${encodeURIComponent(date)}`),
  meCrewEntries: (): Promise<any[]> => req('/api/me/crew-entries'),
  meFlexi: (): Promise<any> => req('/api/me/flexi'),
  mePayPeriod: (date?: string): Promise<any> => req(`/api/me/pay-period${date ? `?date=${date}` : ''}`),
  meStartPayPeriod: (date?: string): Promise<any> => req('/api/me/pay-period/start', { method: 'POST', body: JSON.stringify({ date }) }),
  meSubmitPayPeriod: (date?: string): Promise<any> => req('/api/me/pay-period/submit', { method: 'POST', body: JSON.stringify({ date }) }),
  fxSchemes: (): Promise<any[]> => req('/api/payroll/flexi/schemes'),
  fxSaveScheme: (b: any) => req('/api/payroll/flexi/schemes', { method: 'POST', body: JSON.stringify(b) }),
  fxAssign: (id: string, schemeId: string | null) => req(`/api/payroll/flexi/employees/${id}`, { method: 'PUT', body: JSON.stringify({ schemeId }) }),
  fxBalance: (id: string, asAt?: string): Promise<any> => req(`/api/payroll/flexi/employees/${id}/balance${asAt ? `?asAt=${asAt}` : ''}`),
  fxSettlements: (id: string): Promise<any[]> => req(`/api/payroll/flexi/employees/${id}/settlements`),
  fxSettle: (b: any): Promise<any> => req('/api/payroll/flexi/settle', { method: 'POST', body: JSON.stringify(b) }),
  meCrewResponse: (id: string, b: any) => req(`/api/me/timesheet-entries/${id}/crew-response`, { method: 'POST', body: JSON.stringify(b) }),
  crewEntry: (b: any) => req('/api/time/crew-entries', { method: 'POST', body: JSON.stringify(b) }),
  crewEntries: (from?: string): Promise<any[]> => req(`/api/time/crew-entries${from ? `?from=${from}` : ''}`),
  payRecalculate: (b: any, commit = false): Promise<any> => req(`/api/payroll/recalculate${commit ? '/commit' : ''}`, { method: 'POST', body: JSON.stringify(b) }),
  payWorkforceDashboard: (q: Record<string, string>): Promise<any> => req(`/api/payroll/reports/workforce-dashboard?${new URLSearchParams(q).toString()}`),
  meRequestLeave: (b: any) => req('/api/me/leave', { method: 'POST', body: JSON.stringify(b) }),
  meWithdrawLeave: (id: string) => req(`/api/me/leave/${id}/withdraw`, { method: 'POST' }),
  payTaxTables: (): Promise<any[]> => req('/api/payroll/tax-tables'),
  payLoadTaxTables: (b: any) => req('/api/payroll/tax-tables', { method: 'POST', body: JSON.stringify(b) }),
  mePayslip: (id: string): Promise<any> => req(`/api/me/payslips/${id}`),
  meForms: (): Promise<any> => req('/api/me/forms'),
  meReviews: (): Promise<any> => req('/api/me/reviews'),
  // My Workspace — editable (all scoped/guarded to the acting employee)
  meTimesheets: (): Promise<any[]> => req('/api/me/timesheets'),
  meTimesheet: (id: string): Promise<any> => req(`/api/me/timesheets/${id}`),
  meCreateTimesheet: (dto: any) => req('/api/me/timesheets', { method: 'POST', body: JSON.stringify(dto) }),
  meSaveEntry: (id: string, dto: any) => req(`/api/me/timesheets/${id}/entries`, { method: 'POST', body: JSON.stringify(dto) }),
  meDeleteEntry: (id: string, entryId: string) => req(`/api/me/timesheets/${id}/entries/${entryId}`, { method: 'DELETE' }),
  meSubmitTimesheet: (id: string) => req(`/api/me/timesheets/${id}/submit`, { method: 'POST', body: '{}' }),
  meRoster: (): Promise<any> => req('/api/me/roster'),
  meSaveShift: (dto: any) => req('/api/me/roster', { method: 'POST', body: JSON.stringify(dto) }),
  meDeleteShift: (id: string) => req(`/api/me/roster/${id}`, { method: 'DELETE' }),
  meFormTypes: (): Promise<any[]> => req('/api/me/form-types'),
  meSubmitForm: (dto: any) => req('/api/me/forms', { method: 'POST', body: JSON.stringify(dto) }),
  meWithdrawForm: (id: string) => req(`/api/me/forms/${id}/withdraw`, { method: 'POST', body: '{}' }),
  meReview: (id: string): Promise<any> => req(`/api/me/reviews/${id}`),
  meSaveReview: (id: string, dto: any) => req(`/api/me/reviews/${id}`, { method: 'POST', body: JSON.stringify(dto) }),
  meSaveGoal: (id: string, dto: any) => req(`/api/me/reviews/${id}/goals`, { method: 'POST', body: JSON.stringify(dto) }),
  meSaveCapability: (id: string, dto: any) => req(`/api/me/reviews/${id}/capabilities`, { method: 'POST', body: JSON.stringify(dto) }),
  meSignReview: (id: string) => req(`/api/me/reviews/${id}/sign`, { method: 'POST', body: '{}' }),

  // ---- Driving Range (Hudson Park) -------------------------------------------
  rangeBays: (): Promise<any[]> => req('/api/range/bays'),
  rangeSaveBay: (dto: any) => req('/api/range/bays', { method: 'POST', body: JSON.stringify(dto) }),
  rangeSetBayStatus: (id: string, status: string) => req(`/api/range/bays/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  rangeDeleteBay: (id: string) => req(`/api/range/bays/${id}`, { method: 'DELETE' }),
  rangeProducts: (): Promise<any[]> => req('/api/range/products'),
  /** Retiring a product is `isActive: false` through here, and only through
   *  here. `DELETE /api/range/products/:id` used to exist and did not delete:
   *  it set the same flag this does, so a fee schedule had two ways out, one of
   *  them lying about what it did. The route is gone. */
  rangeSaveProduct: (dto: any) => req('/api/range/products', { method: 'POST', body: JSON.stringify(dto) }),
  rangeConfig: (): Promise<any> => req('/api/range/config'),
  rangeSaveConfig: (dto: any) => req('/api/range/config', { method: 'POST', body: JSON.stringify(dto) }),
  rangeSaveHours: (dto: any) => req('/api/range/hours', { method: 'POST', body: JSON.stringify(dto) }),
  rangeBallAccounts: (q?: string): Promise<any[]> => req(`/api/range/ball-accounts${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  rangeBallAccount: (customerId: string): Promise<any> => req(`/api/range/ball-accounts/${customerId}`),
  rangeBuyValueCard: (dto: any) => req('/api/range/value-card', { method: 'POST', body: JSON.stringify(dto) }),
  rangeAdjustBalance: (dto: any) => req('/api/range/adjust-balance', { method: 'POST', body: JSON.stringify(dto) }),
  rangeLiability: (): Promise<any> => req('/api/range/liability'),
  rangeBoard: (date?: string): Promise<any> => req(`/api/range/board${date ? `?date=${date}` : ''}`),
  rangeBookings: (q: { date?: string; status?: string; q?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, String(v)));
    const qs = p.toString(); return req(`/api/range/bookings${qs ? `?${qs}` : ''}`);
  },
  rangeCreateBooking: (dto: any) => req('/api/range/bookings', { method: 'POST', body: JSON.stringify(dto) }),
  rangeCheckIn: (id: string) => req(`/api/range/bookings/${id}/check-in`, { method: 'POST', body: '{}' }),
  rangeNoShow: (id: string) => req(`/api/range/bookings/${id}/no-show`, { method: 'POST', body: '{}' }),
  rangeComplete: (id: string) => req(`/api/range/bookings/${id}/complete`, { method: 'POST', body: '{}' }),
  rangeCancel: (id: string) => req(`/api/range/bookings/${id}/cancel`, { method: 'POST', body: '{}' }),
  rangeMove: (id: string, bayId: string) => req(`/api/range/bookings/${id}/move`, { method: 'POST', body: JSON.stringify({ bayId }) }),
  rangeAddBalls: (id: string, dto: any) => req(`/api/range/bookings/${id}/add-balls`, { method: 'POST', body: JSON.stringify(dto) }),

  // ---- driving range phase 2 ----
  rangeSummary: (): Promise<any> => req('/api/range/summary'),
  // household members
  rangeMembers: (customerId: string): Promise<any[]> => req(`/api/range/members?customerId=${customerId}`),
  rangeSaveMember: (dto: any) => req('/api/range/members', { method: 'POST', body: JSON.stringify(dto) }),
  rangeDeleteMember: (id: string) => req(`/api/range/members/${id}`, { method: 'DELETE' }),
  // coaches + availability
  rangeCoaches: (): Promise<any[]> => req('/api/range/coaches'),
  rangeSaveCoach: (dto: any) => req('/api/range/coaches', { method: 'POST', body: JSON.stringify(dto) }),
  rangeCoachStatus: (id: string, status: string) => req(`/api/range/coaches/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  rangeAvailability: (coachId: string): Promise<any[]> => req(`/api/range/coaches/${coachId}/availability`),
  rangeSaveAvailability: (dto: any) => req('/api/range/availability', { method: 'POST', body: JSON.stringify(dto) }),
  rangeDeleteAvailability: (id: string) => req(`/api/range/availability/${id}`, { method: 'DELETE' }),
  // lessons
  rangeLessons: (q: { date?: string; coachId?: string; status?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, String(v)));
    const qs = p.toString(); return req(`/api/range/lessons${qs ? `?${qs}` : ''}`);
  },
  rangeCreateLesson: (dto: any) => req('/api/range/lessons', { method: 'POST', body: JSON.stringify(dto) }),
  rangeCompleteLesson: (id: string, attendance?: string) => req(`/api/range/lessons/${id}/complete`, { method: 'POST', body: JSON.stringify({ attendance }) }),
  rangeCancelLesson: (id: string) => req(`/api/range/lessons/${id}/cancel`, { method: 'POST', body: '{}' }),
  rangeNoShowLesson: (id: string) => req(`/api/range/lessons/${id}/no-show`, { method: 'POST', body: '{}' }),
  // programs + sessions + enrolments
  rangePrograms: (): Promise<any[]> => req('/api/range/programs'),
  rangeProgram: (id: string): Promise<any> => req(`/api/range/programs/${id}`),
  rangeSaveProgram: (dto: any) => req('/api/range/programs', { method: 'POST', body: JSON.stringify(dto) }),
  rangeProgramStatus: (id: string, status: string) => req(`/api/range/programs/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  rangeSaveSession: (dto: any) => req('/api/range/sessions', { method: 'POST', body: JSON.stringify(dto) }),
  rangeDeleteSession: (id: string) => req(`/api/range/sessions/${id}`, { method: 'DELETE' }),
  rangeEnrol: (dto: any) => req('/api/range/enrolments', { method: 'POST', body: JSON.stringify(dto) }),
  rangeEnrolStatus: (id: string, status: string) => req(`/api/range/enrolments/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  // vouchers
  rangeVouchers: (q?: string): Promise<any[]> => req(`/api/range/vouchers${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  rangeIssueVoucher: (dto: any) => req('/api/range/vouchers', { method: 'POST', body: JSON.stringify(dto) }),
  rangeRedeemVoucher: (dto: any) => req('/api/range/vouchers/redeem', { method: 'POST', body: JSON.stringify(dto) }),
  rangeVoidVoucher: (id: string) => req(`/api/range/vouchers/${id}/void`, { method: 'POST', body: '{}' }),
  // promotions
  rangePromotions: (): Promise<any[]> => req('/api/range/promotions'),
  rangeSavePromotion: (dto: any) => req('/api/range/promotions', { method: 'POST', body: JSON.stringify(dto) }),
  rangeTogglePromotion: (id: string, active: boolean) => req(`/api/range/promotions/${id}/toggle`, { method: 'POST', body: JSON.stringify({ active }) }),
  rangeApplyPromotion: (code: string, subtotal: number): Promise<any> => req('/api/range/promotions/apply', { method: 'POST', body: JSON.stringify({ code, subtotal }) }),
  // closures + waitlist
  rangeClosures: (): Promise<any[]> => req('/api/range/closures'),
  rangeCreateClosure: (dto: any) => req('/api/range/closures', { method: 'POST', body: JSON.stringify(dto) }),
  rangeDeleteClosure: (id: string) => req(`/api/range/closures/${id}`, { method: 'DELETE' }),
  rangeWaitlist: (date?: string): Promise<any[]> => req(`/api/range/waitlist${date ? `?date=${date}` : ''}`),
  rangeJoinWaitlist: (dto: any) => req('/api/range/waitlist', { method: 'POST', body: JSON.stringify(dto) }),
  rangeOfferWaitlist: (id: string, hours?: number) => req(`/api/range/waitlist/${id}/offer`, { method: 'POST', body: JSON.stringify({ hours }) }),
  rangeWaitlistStatus: (id: string, status: string) => req(`/api/range/waitlist/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  // devices
  rangeDevices: (): Promise<any[]> => req('/api/range/devices'),
  rangeSaveDevice: (dto: any) => req('/api/range/devices', { method: 'POST', body: JSON.stringify(dto) }),
  rangeHeartbeat: (dto: any) => req('/api/range/devices/heartbeat', { method: 'POST', body: JSON.stringify(dto) }),
  rangeDeleteDevice: (id: string) => req(`/api/range/devices/${id}`, { method: 'DELETE' }),
  // notifications
  rangeTemplates: (): Promise<any[]> => req('/api/range/notification-templates'),
  rangeSaveTemplate: (dto: any) => req('/api/range/notification-templates', { method: 'POST', body: JSON.stringify(dto) }),
  rangeNotifications: (limit?: number): Promise<any[]> => req(`/api/range/notifications${limit ? `?limit=${limit}` : ''}`),
  rangeSendNotification: (dto: any) => req('/api/range/notifications/send', { method: 'POST', body: JSON.stringify(dto) }),
  // orders + payments
  rangeOrders: (q: { status?: string; q?: string } = {}): Promise<any[]> => {
    const p = new URLSearchParams(); Object.entries(q).forEach(([k, v]) => v && p.set(k, String(v)));
    const qs = p.toString(); return req(`/api/range/orders${qs ? `?${qs}` : ''}`);
  },
  rangeOrder: (id: string): Promise<any> => req(`/api/range/orders/${id}`),
  rangeCreateOrder: (dto: any) => req('/api/range/orders', { method: 'POST', body: JSON.stringify(dto) }),
  rangePayOrder: (id: string, dto: any) => req(`/api/range/orders/${id}/pay`, { method: 'POST', body: JSON.stringify(dto) }),
  rangeRefundOrder: (id: string) => req(`/api/range/orders/${id}/refund`, { method: 'POST', body: '{}' }),
  rangeCancelOrder: (id: string) => req(`/api/range/orders/${id}/cancel`, { method: 'POST', body: '{}' }),
};

// ---- Notifications ----------------------------------------------------------
// The council's messages to residents, and the catalogue of switches residents
// consent through. Kept as its own client object rather than more `api.*`
// methods because the module is permissioned in three tiers of its own
// (view / edit / send / admin) and reads better grouped.
export interface NotificationTopic {
  id: string; categoryId?: string; code: string; name: string; description?: string | null;
  sortOrder: number; defaultEnabled: boolean; isActive: boolean;
  // Present only on the subscribers view, which counts who would receive a
  // notice on this topic today.
  subscribers?: number;
}
/** The ways a notification can travel. In-app is always one of them. */
export type NotificationChannel = 'inapp' | 'email' | 'sms' | 'push';
export interface NotificationCategory {
  id: string; code: string; name: string; description?: string | null;
  icon?: string | null; tone?: string | null; sortOrder: number;
  defaultEnabled: boolean; isSystem: boolean; isActive: boolean;
  /**
   * How a resident who has never touched their settings is told about this
   * category. Always contains 'inapp' — the server forces it in on save,
   * because the in-app copy is the record of what the council said and is not
   * something a resident (or an administrator) opts out of. Email and SMS are
   * the parts an administrator actually decides.
   */
  defaultChannels: NotificationChannel[];
  topics: NotificationTopic[];
  subscribers?: number;
}
export type NotificationStatus = 'draft' | 'sent' | 'cancelled';
export type NotificationAudience = 'subscribers' | 'all' | 'customer';
export interface NotificationMessage {
  id: string; reference: string; title: string; body?: string | null;
  status: NotificationStatus; audience: NotificationAudience; source: 'staff' | 'system';
  sentAt?: string | null; sentCount: number; scheduledFor?: string | null; createdAt: string;
  linkScreen?: string | null;
  categoryId: string; category: string; icon?: string | null; tone?: string | null;
  topicId?: string | null; topic?: string | null;
  customer?: string | null;
  // Which channels this notice was (or will be) sent on. Null means "whatever
  // the category is set to", which is what staff want almost always — an
  // override is worth storing only when somebody deliberately made one.
  channels?: NotificationChannel[] | null;
  // Deliveries that have been opened. Alongside sentCount this is the only
  // honest answer to "did that notice actually land?".
  readCount: number;
}
export interface NotificationMessageDetail extends NotificationMessage {
  linkParams?: Record<string, any> | null;
  customerId?: string | null; moduleCode?: string | null; sourceRecordId?: string | null;
  stats: { delivered: number; read: number };
  /* ===================== WHEN THE WORDS ARE NOT YOURS TO READ ===============
   *
   * Deciding a rates hardship application writes the decision reason into the
   * notice that goes to the resident, and that reason is the household's
   * circumstances in their own words. Every notice in the product lands in one
   * register, so `notifications.view` reached it, which is how a permission
   * settled on the rates module leaked out through a different module's screen.
   *
   * A notice therefore carries a MARKING, written at the moment it is sent and
   * keyed on the event rather than on the module: the module here is rates, and
   * `rates.view` is the very permission that was found insufficient. On a marked
   * notice, a reader without the matching permission gets `body: null`,
   * `bodyWithheld: true`, and a sentence the SERVER composes.
   *
   * Render `bodyWithheldNote` where the body would have been. Do not write a
   * second wording in the browser, and do not work out the entitlement here:
   * read the flag off the row. Two wordings for one refusal is how they drift,
   * and an entitlement decided in a browser is not an entitlement.
   *
   * Everything else on the notice stands and is deliberately NOT withheld: the
   * title, who it went to, which channels it went out on, when, and whether it
   * was read. An officer needs to see that the council wrote to somebody on the
   * fourteenth without reading what it said. */
  bodyWithheld?: boolean;
  bodyWithheldNote?: string | null;
}
// ---- Single Touch Payroll --------------------------------------------------
/** The lodgement worksheet: the figures, as a file, ready to lodge elsewhere. */
export interface StpWorksheet { fileName: string; csv: string; rowCount: number }
/** An officer's statement that the council lodged this pay event itself. */
export interface StpLodgementRecord {
  /** What the ATO gave back. Required, and never generated by this product. */
  atoReceiptReference: string;
  lodgementChannel: 'registered_agent' | 'sending_service_provider' | 'ato_online' | 'other' | string;
  /** yyyy-mm-dd, the date it was actually lodged, which may be in the past. */
  lodgedOn: string;
  note?: string;
}

/**
 * How one delivery went, on one channel.
 *
 * 'simulated' is not a variety of 'delivered' and is kept apart from it for the
 * same reason 'withheld' is: the resident was reachable, the council pressed
 * Send, and nothing left the building. Text messages are simulated in every
 * install of this product, so folding them into 'delivered' would answer "did
 * the texts go out?" with a green tick and a lie. See sendSms() in
 * apps/api/src/notifications/notifications.service.ts.
 */
export type NotificationDeliveryStatus = 'queued' | 'delivered' | 'simulated' | 'withheld' | 'failed' | 'skipped';
export interface NotificationRecipient {
  id: string; readAt?: string | null; receivedAt: string;
  customerId: string; customer: string; customerNumber?: string | null;
  /** One row per person PER CHANNEL, so the same resident appears more than once. */
  channel: NotificationChannel;
  /**
   * 'skipped' is not a failure: it means the council holds no email address or
   * mobile number for that resident, so there was nothing to send to. It is a
   * work list for the customer-service team, not an incident.
   */
  status: NotificationDeliveryStatus;
  sentAt?: string | null;
  /** The address or number it actually went to — blank when it was skipped. */
  sentTo?: string | null;
  /** Why a 'failed' row failed, in the provider's own words. */
  error?: string | null;
}
/** How the deliveries drawer narrows and pages a send. `q` searches the
 *  resident's name, their customer number and the address it went to — ONE
 *  parameter over three things, which is why the drawer has one box for it and
 *  says all three in its placeholder rather than offering three that all widen
 *  the same search. */
export interface NotificationRecipientQuery {
  channel?: NotificationChannel | '';
  status?: NotificationDeliveryStatus | '';
  q?: string;
  limit?: number;
  offset?: number;
}
/** The composition of the WHOLE send (or of whatever the filters match), counted
 *  in the database. `byChannel[ch].byStatus` holds one figure per delivery status
 *  actually present, so a notice sent in the app only carries no email or SMS
 *  entry at all and the drawer draws no panel implying it tried. */
export interface NotificationRecipientTally {
  total: number;
  cap: number;
  byChannel: Record<string, { total: number; read: number; byStatus: Record<string, number> }>;
}
/** What gets saved. `code` is accepted only on create — the server refuses to
 *  change it afterwards, because system messages find their category by code. */
export interface NotificationCategoryDto {
  id?: string; code?: string; name: string; description?: string | null;
  icon?: string | null; tone?: string | null; sortOrder?: number;
  defaultEnabled?: boolean; isActive?: boolean;
  /** 'inapp' is added server-side whatever is sent, so the drawer only has to
   *  decide about email and SMS. */
  defaultChannels?: NotificationChannel[];
}
export interface NotificationTopicDto {
  id?: string; categoryId: string; code?: string; name: string; description?: string | null;
  sortOrder?: number; defaultEnabled?: boolean; isActive?: boolean;
}
export interface NotificationMessageDto {
  id?: string; categoryId: string; topicId?: string | null; title: string; body?: string | null;
  audience: NotificationAudience; customerId?: string | null;
  linkScreen?: string | null; linkParams?: Record<string, any>; scheduledFor?: string | null;
  /** Omitted or null means "send it however the category is set" — the answer
   *  staff want almost every time, and the one that keeps following the category
   *  if an administrator changes it before this draft goes out. */
  channels?: NotificationChannel[] | null;
}
export const notifications = {
  // catalogue (notifications.admin to write)
  categories: (activeOnly?: boolean): Promise<NotificationCategory[]> =>
    req(`/api/notifications/categories${activeOnly ? '?activeOnly=1' : ''}`),
  saveCategory: (dto: NotificationCategoryDto): Promise<{ id: string }> =>
    req('/api/notifications/categories', { method: 'POST', body: JSON.stringify(dto) }),
  deleteCategory: (id: string): Promise<{ id: string; deleted: boolean }> =>
    req(`/api/notifications/categories/${id}`, { method: 'DELETE' }),
  saveTopic: (dto: NotificationTopicDto): Promise<{ id: string }> =>
    req('/api/notifications/topics', { method: 'POST', body: JSON.stringify(dto) }),
  deleteTopic: (id: string): Promise<{ id: string; deleted: boolean }> =>
    req(`/api/notifications/topics/${id}`, { method: 'DELETE' }),

  // who is listening — the categories with a subscriber count on each, plus the
  // number of app accounts those counts are a proportion of.
  subscribers: (): Promise<{ accounts: number; categories: NotificationCategory[] }> =>
    req('/api/notifications/subscribers'),

  // messages
  messages: (q: { status?: string; categoryId?: string; q?: string } = {}): Promise<NotificationMessage[]> => {
    const p = new URLSearchParams();
    Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const qs = p.toString();
    return req(`/api/notifications/messages${qs ? `?${qs}` : ''}`);
  },
  /** How many messages the same filters really match. The register returns 300,
   *  and most of those are automatic notifications the modules raised rather
   *  than anything an officer composed. */
  messagesCount: (q: { status?: string; categoryId?: string; q?: string } = {}): Promise<RegisterCount> => {
    const p = new URLSearchParams();
    Object.entries(q).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const qs = p.toString();
    return req(`/api/notifications/messages/count${qs ? `?${qs}` : ''}`);
  },
  message: (id: string): Promise<NotificationMessageDetail> => req(`/api/notifications/messages/${id}`),
  /** ONE PAGE of the deliveries for a notice. It used to return the first 1,000
   *  rows as a bare array and the drawer split and totalled THOSE in the browser,
   *  so on a council-wide send — one row per resident per channel, tens of
   *  thousands of them — "how many people did we text this to?" was answered from
   *  a page. Filters and the free-text search run in the database; the figures
   *  come from `recipientsCount` below, over the whole send. */
  recipients: (id: string, q: NotificationRecipientQuery = {}): Promise<{ rows: NotificationRecipient[]; limit: number; offset: number }> => {
    const p = new URLSearchParams();
    if (q.channel) p.set('channel', q.channel);
    if (q.status) p.set('status', q.status);
    if (q.q) p.set('q', q.q);
    if (q.limit != null) p.set('limit', String(q.limit));
    if (q.offset) p.set('offset', String(q.offset));
    const qs = p.toString();
    return req(`/api/notifications/messages/${id}/recipients${qs ? `?${qs}` : ''}`);
  },
  /** What happened to EVERY delivery the same filters match, per channel, counted
   *  in the database. Each of these figures is one a council quotes out loud, and
   *  each of them was a `filter().length` over the capped page. */
  recipientsCount: (id: string, q: Omit<NotificationRecipientQuery, 'limit' | 'offset'> = {}): Promise<NotificationRecipientTally> => {
    const p = new URLSearchParams();
    if (q.channel) p.set('channel', q.channel);
    if (q.status) p.set('status', q.status);
    if (q.q) p.set('q', q.q);
    const qs = p.toString();
    return req(`/api/notifications/messages/${id}/recipients/count${qs ? `?${qs}` : ''}`);
  },
  saveMessage: (dto: NotificationMessageDto): Promise<{ id: string; reference?: string }> =>
    req('/api/notifications/messages', { method: 'POST', body: JSON.stringify(dto) }),
  deleteMessage: (id: string): Promise<{ id: string; deleted: boolean }> =>
    req(`/api/notifications/messages/${id}`, { method: 'DELETE' }),

  /** How many residents a notice would reach if it were sent right now. The
   *  same SQL the send uses, so the number on screen is the number delivered. */
  audiencePreview: (dto: { categoryId?: string; topicId?: string | null; audience: NotificationAudience; customerId?: string | null }): Promise<{ count: number }> =>
    req('/api/notifications/audience-preview', { method: 'POST', body: JSON.stringify(dto) }),
  /** Irreversible: it writes a delivery row per resident. Needs notifications.send. */
  send: (id: string): Promise<{ id: string; status: 'sent'; delivered: number }> =>
    req(`/api/notifications/messages/${id}/send`, { method: 'POST', body: '{}' }),
};

/* ---------------------------------------------------------------------------
 * Notifications → Push Credentials (Apple and Google).
 *
 * THE CREDENTIAL NEVER COMES BACK OUT. `settings` returns everything except the
 * key, plus `hasCredential`. That is the shape the mail settings were rewritten
 * into after they were found returning the council's mailbox password to every
 * staff member who opened the screen, hidden by an `<input type="password">`
 * from the person at the desk and from nobody else. An Apple .p8 is worse: it is
 * the ability to put a notification on the lock screen of every resident of the
 * local government area.
 *
 * So writes are "blank means leave it alone", and `save` simply omits
 * `credential` when there is nothing new to send. `clearCredential` is the deliberate
 * way to remove one. A form that could not read a secret back must not be able
 * to wipe one by being saved with an empty box.
 *
 * `available: false` with a `reason` is a real answer, not an error: not
 * migrated, not configured yet, switched off, or a stored key this server can no
 * longer decrypt. Each is a different sentence and the screen renders the
 * sentence rather than a switch that would do nothing.
 * ------------------------------------------------------------------------- */
export type NativePushTransport = 'apns' | 'fcm';

export type NativeTransportStatus = {
  transport: NativePushTransport;
  /** Is a credential stored at all? Never the credential itself. */
  hasCredential: boolean;
  isActive: boolean;
  /** Can this server actually send on it right now? */
  available: boolean;
  /** Why not, in a sentence a council officer can act on. Null when available. */
  reason: string | null;
  apnsKeyId: string | null;
  apnsTeamId: string | null;
  apnsTopic: string | null;
  apnsEnvironment: 'sandbox' | 'production' | null;
  fcmProjectId: string | null;
  fcmClientEmail: string | null;
  fcmTokenUri: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  /** How many devices are registered on this transport. A count, never a token. */
  devices: number;
};

/** What a transport's form may send. Every field is optional and an omitted one
 *  is left alone; `credential` is write-only and blank means "keep the stored
 *  one". Apple takes the first four, Google the last three. */
export type NativePushPatch = {
  isActive?: boolean;
  keyId?: string;
  teamId?: string;
  topic?: string;
  environment?: 'sandbox' | 'production';
  projectId?: string;
  clientEmail?: string;
  tokenUri?: string;
  credential?: string;
};

export const nativePush = {
  settings: (): Promise<{ transports: NativeTransportStatus[] }> => req('/api/push/native/settings'),
  /** Answers with the whole re-read state, so a screen never has to guess what
   *  the save made true. */
  save: (transport: NativePushTransport, patch: NativePushPatch): Promise<{ transports: NativeTransportStatus[] }> =>
    req(`/api/push/native/settings/${transport}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  /** Remove a stored credential. The counterpart to "blank means leave it alone". */
  clearCredential: (transport: NativePushTransport): Promise<{ transports: NativeTransportStatus[] }> =>
    req(`/api/push/native/settings/${transport}/clear-secret`, { method: 'POST', body: '{}' }),
};

// ---- Low-code screen builder (Phase 4) --------------------------------------
export interface ScreenNode {
  type: string; key?: string; label?: string; text?: string; title?: string;
  required?: boolean; readonly?: boolean; visible?: boolean; options?: string[];
  placeholder?: string; helpText?: string; children?: ScreenNode[];
}
export interface ScreenRule { when: any; effects: Array<{ target: string; action: string; value?: any }>; }
export interface ScreenVersion { version: number; state: string; layout: ScreenNode; rules: ScreenRule[]; notes?: string; publishedAt?: string; createdAt?: string; }
export interface ScreenDetail {
  id: string; key: string; name: string; screenType: string; entityCode?: string | null; description?: string | null; isActive: boolean; residentFacing?: boolean;
  draft: ScreenVersion | null; published: ScreenVersion | null; versions: ScreenVersion[];
}
/** One completed form, with each answer already paired to the label the person
 *  actually saw — taken from the version of the screen they filled in. */
export interface ScreenSubmission {
  id: string; version: number; submittedAt: string;
  submittedBy: string; submittedByKind: 'resident' | 'staff' | 'anonymous'; customerEmail?: string | null;
  answers: Array<{ key: string; label: string; value: string }>;
  stage?: string | null; outcome?: string | null; closedAt?: string | null; signatureFields?: string[];
}
export const lowcode = {
  screens: (): Promise<any[]> => req('/api/meta/screens'),
  screen: (key: string): Promise<ScreenDetail> => req(`/api/meta/screens/${key}`),
  history: (key: string): Promise<any[]> => req(`/api/meta/screens/${key}/history`),
  // What people have actually sent in through a published form. Until this
  // existed a form was write-only: a resident's complaint was stored and could
  // not be read back by anyone, on any screen.
  submissions: (key: string): Promise<ScreenSubmission[]> => req(`/api/meta/screens/${key}/submissions`),
  validate: (dto: { layout: any; rules: any }): Promise<{ ok: boolean; errors: string[] }> =>
    req('/api/meta/screens/validate', { method: 'POST', body: JSON.stringify(dto) }),
  saveDraft: (dto: { key: string; name?: string; description?: string; screenType?: string; residentFacing?: boolean; layout: any; rules: any; notes?: string }): Promise<ScreenDetail> =>
    req('/api/meta/screens', { method: 'POST', body: JSON.stringify(dto) }),
  publish: (key: string, notes?: string): Promise<{ key: string; version: number }> =>
    req(`/api/meta/screens/${key}/publish`, { method: 'POST', body: JSON.stringify({ notes }) }),
  rollback: (key: string, toVersion: number): Promise<{ key: string; version: number }> =>
    req(`/api/meta/screens/${key}/rollback`, { method: 'POST', body: JSON.stringify({ toVersion }) }),
  // staff runtime (render published screens inside the web app — any staff)
  runtimeScreens: (): Promise<Array<{ key: string; name: string; screenType: string; version: number }>> => req('/api/meta/runtime/screens'),
  runtimeScreen: (key: string): Promise<{ key: string; name: string; screenType: string; version: number; layout: ScreenNode; rules: ScreenRule[] }> => req(`/api/meta/runtime/screens/${key}`),
  runtimeSubmit: (key: string, data: Record<string, any>, session?: string): Promise<{ ok: boolean; id: string }> => req(`/api/meta/runtime/screens/${key}/submit${session ? `?session=${encodeURIComponent(session)}` : ''}`, { method: 'POST', body: JSON.stringify(data) }),
  // Build 45 (FRM-07): what happened on a form, with no answer in it, and a draft kept for later.
  runtimeEvents: (key: string, dto: { sessionId: string; version?: number; events: Array<{ event: string; page?: number; pageTitle?: string; field?: string }> }) => req(`/api/meta/runtime/screens/${key}/events`, { method: 'POST', body: JSON.stringify(dto) }),
  runtimeDraft: (key: string): Promise<{ data: Record<string, any>; sessionId: string | null; updatedAt: string } | null> => req(`/api/meta/runtime/screens/${key}/draft`),
  runtimeSaveDraft: (key: string, dto: { data: Record<string, any>; sessionId?: string }) => req(`/api/meta/runtime/screens/${key}/draft`, { method: 'POST', body: JSON.stringify(dto) }),
  runtimeClearDraft: (key: string) => req(`/api/meta/runtime/screens/${key}/draft/clear`, { method: 'POST', body: '{}' }),
  analytics: (key: string, q: { version?: number; from?: string; to?: string } = {}): Promise<any> => req(`/api/meta/screens/${key}/analytics?${new URLSearchParams(Object.entries(q).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString()}`),
  saveProcessing: (key: string, dto: { stages?: string[]; slaDays?: number | null }) => req(`/api/meta/screens/${key}/processing`, { method: 'POST', body: JSON.stringify(dto) }),
  moveStage: (key: string, id: string, dto: { stage: string; note?: string; outcome?: string }) => req(`/api/meta/screens/${key}/submissions/${id}/stage`, { method: 'POST', body: JSON.stringify(dto) }),
  stageHistory: (key: string, id: string): Promise<any[]> => req(`/api/meta/screens/${key}/submissions/${id}/history`),
  submissionSignature: (key: string, id: string, field: string): Promise<any> => req(`/api/meta/screens/${key}/submissions/${id}/signatures/${encodeURIComponent(field)}`),
  // screen unpublish / delete
  unpublish: (key: string): Promise<any> => req(`/api/meta/screens/${key}/unpublish`, { method: 'POST', body: '{}' }),
  remove: (key: string): Promise<any> => req(`/api/meta/screens/${key}`, { method: 'DELETE' }),
};

// ---- Low-code query / list designer (Phase 5) -------------------------------
export type ChartType = 'bar' | 'line' | 'pie' | 'donut';
export interface QueryDef {
  source: string; columns?: string[]; filters?: Array<{ field: string; op: string; value?: any; param?: boolean; label?: string }>; sort?: Array<{ field: string; dir: string }>; limit?: number;
  /** Related tables brought in by reference column (11 November). */
  joins?: string[];
  groupBy?: string; groupDate?: 'day' | 'month' | 'year';
  aggregate?: { fn: 'count' | 'sum' | 'avg' | 'min' | 'max'; field?: string };
  chart?: { type: ChartType; label?: string; value?: string } | null;
  layout?: 'list' | 'chart' | 'both';
}
export type QuerySourceCol = { key: string; label: string; type: string };
export type QuerySource = { code: string; label: string; curated?: boolean; columns: QuerySourceCol[]; relations?: Array<{ fk: string; table: string; label: string; columns: QuerySourceCol[] }> };
export interface QueryDetail { id: string; key: string; name: string; sourceCode: string; description?: string | null; draft: any; published: any; versions: any[]; }
export interface RunResult { key?: string; name?: string; version?: number; columns: Array<{ key: string; label: string; type?: string }>; rows: Array<Record<string, any>>; params?: Array<{ field: string; label: string; op: string }>;
  presentation?: { chart: { type: ChartType; label?: string; value?: string } | null; layout: 'list' | 'chart' | 'both' }; }
export const lcQuery = {
  catalogue: (): Promise<{ operators: string[]; sources: QuerySource[] }> => req('/api/meta/queries/_catalogue'),
  list: (): Promise<any[]> => req('/api/meta/queries'),
  get: (key: string): Promise<QueryDetail> => req(`/api/meta/queries/${key}`),
  history: (key: string): Promise<any[]> => req(`/api/meta/queries/${key}/history`),
  validate: (definition: QueryDef): Promise<{ ok: boolean; errors: string[] }> => req('/api/meta/queries/validate', { method: 'POST', body: JSON.stringify({ definition }) }),
  preview: (definition: QueryDef): Promise<RunResult> => req('/api/meta/queries/preview', { method: 'POST', body: JSON.stringify({ definition }) }),
  saveDraft: (dto: { key: string; name?: string; description?: string; definition: QueryDef; notes?: string }): Promise<QueryDetail> => req('/api/meta/queries', { method: 'POST', body: JSON.stringify(dto) }),
  publish: (key: string): Promise<any> => req(`/api/meta/queries/${key}/publish`, { method: 'POST', body: '{}' }),
  unpublish: (key: string): Promise<any> => req(`/api/meta/queries/${key}/unpublish`, { method: 'POST', body: '{}' }),
  rollback: (key: string, toVersion: number): Promise<any> => req(`/api/meta/queries/${key}/rollback`, { method: 'POST', body: JSON.stringify({ toVersion }) }),
  remove: (key: string): Promise<any> => req(`/api/meta/queries/${key}`, { method: 'DELETE' }),
  // runtime (any staff)
  runtimeList: (): Promise<Array<{ key: string; name: string; sourceCode: string; version: number }>> => req('/api/meta/runtime/queries'),
  run: (key: string, params?: Record<string, any>): Promise<RunResult> => {
    const p = new URLSearchParams();
    if (params) for (const [k, v] of Object.entries(params)) if (v !== '' && v != null) p.set('p_' + k, String(v));
    const qs = p.toString();
    return req(`/api/meta/runtime/queries/${key}${qs ? `?${qs}` : ''}`);
  },
};

// ---- Low-code navigation designer -------------------------------------------
/**
 * A menu entry. The last three fields arrived with migration 0294, when this
 * table started composing the RESIDENT app's menu as well as the staff sidebar
 * — which is what migration 0129 said it was for and what never got wired up.
 *
 *   audience     which menu it appears in. 'staff' is the default and what
 *                every pre-0294 row is, so nothing moved on upgrade.
 *   showOnHome   resident items only: also offer it as a home-screen tile. The
 *                drawer menu always carries it.
 *   subLabel     the line under the label on a resident home tile.
 *
 * 'module' is a fourth target type, and the only one that CHANGES something
 * already in the app rather than adding to it: targetKey names a part of the
 * resident app ('rates', 'appointments'), and the council's label, sub-line,
 * section and order replace the ones compiled into the app.
 */
export interface NavItem {
  id?: string; section: string; label: string; icon?: string | null;
  targetType: 'screen' | 'query' | 'url' | 'module';
  targetKey?: string | null; url?: string | null; sortOrder?: number; isActive?: boolean;
  audience?: 'staff' | 'resident' | 'both'; showOnHome?: boolean; subLabel?: string | null;
}
export const lcNav = {
  list: (): Promise<NavItem[]> => req('/api/meta/nav'),
  residentModules: (): Promise<Array<{ key: string; label: string }>> => req('/api/meta/nav/resident-modules'),
  save: (dto: NavItem): Promise<{ id: string }> => req('/api/meta/nav', { method: 'POST', body: JSON.stringify(dto) }),
  remove: (id: string): Promise<any> => req(`/api/meta/nav/${id}`, { method: 'DELETE' }),
  runtime: (): Promise<Array<{ section: string; items: NavItem[] }>> => req('/api/meta/runtime/nav'),
};

/* ===========================================================================
 * Council Meeting Management — the governance module (§5–§9 of the spec).
 *
 * TWO CLIENTS, AND THE LINE BETWEEN THEM IS THE CONFIDENTIAL SPLIT.
 *
 *   `gov`        the STAFF surface, under /api/governance. Every route is
 *                permission-gated, and the ones that return the content of a
 *                confidential report or a closed-session item additionally
 *                require governance.confidential. What comes back for an
 *                officer without that grant is already redacted by the server
 *                (ReportService.accessFor, MeetingService.itemsFor) — the
 *                screens render what they are given and never re-derive
 *                "may I show this?" from a permission list of their own.
 *
 *   `govPublic`  the PUBLIC surface, under /api/portal. Anonymous, and every
 *                one of these endpoints reads a SQL view — v_public_agenda_item,
 *                v_public_minute_item, v_public_resolution — in which a
 *                confidential item does not exist at all. That is why the
 *                public register screen calls nothing but this object: a
 *                screen that could reach a staff route is a screen one prop
 *                away from publishing a closed-session item.
 * ========================================================================= */
export type GovAccess = {
  view: boolean; edit: boolean; delete: boolean; review: boolean; authorise: boolean;
  lateItem: boolean; meeting: boolean; publish: boolean; confidential: boolean;
  plan?: boolean;
};
export type GovDiffLine = { op: 'same' | 'added' | 'removed'; text: string };
export type GovSectionDiff = {
  code: string; heading: string; status: 'unchanged' | 'changed' | 'added' | 'removed';
  addedLines: number; removedLines: number; lines?: GovDiffLine[]; note?: string;
};
export type GovReportDiff = {
  from: number; to: number; titleChanged: boolean; fromTitle: string; toTitle: string;
  confidentialityChanged: boolean; sections: GovSectionDiff[];
  totals: { added: number; removed: number; sectionsChanged: number };
};

export const gov = {
  // ---- Who am I, and what are the rules here? ------------------------------
  myAccess: (): Promise<GovAccess> => req('/api/governance/my-access'),
  me: (): Promise<any> => req('/api/governance/me'),
  ruleset: (): Promise<any> => req('/api/governance/ruleset'),
  closureGrounds: (): Promise<any[]> => req('/api/governance/closure-grounds'),
  settings: (): Promise<any> => req('/api/governance/settings'),
  templates: (): Promise<any[]> => req('/api/governance/report-templates'),

  // ---- Reports (§6) --------------------------------------------------------
  reports: (q: Record<string, any> = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== '' && v != null) p.set(k, String(v));
    const qs = p.toString();
    return req(`/api/governance/reports${qs ? `?${qs}` : ''}`);
  },
  /** How many reports the same filters really match, rather than the 500 the
   *  register shows. Ordered by last change, so the reports that fall off the end
   *  are the settled ones somebody is asking about months later. */
  reportsCount: (q: Record<string, any> = {}): Promise<RegisterCount> => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== '' && v != null) p.set(k, String(v));
    const qs = p.toString();
    return req(`/api/governance/reports/count${qs ? `?${qs}` : ''}`);
  },
  report: (id: string): Promise<any> => req(`/api/governance/reports/${id}`),
  createReport: (dto: any): Promise<{ id: string; reference: string }> =>
    req('/api/governance/reports', { method: 'POST', body: JSON.stringify(dto) }),
  updateReport: (id: string, dto: any): Promise<any> =>
    req(`/api/governance/reports/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),

  addContributor: (id: string, dto: any): Promise<any> =>
    req(`/api/governance/reports/${id}/contributors`, { method: 'POST', body: JSON.stringify(dto) }),
  removeContributor: (id: string, contributorId: string): Promise<any> =>
    req(`/api/governance/reports/${id}/contributors/${contributorId}`, { method: 'DELETE' }),

  // §6.2's section lock. Cooperative and expiring — the claim a person sees.
  lockSection: (sectionId: string, minutes = 15): Promise<any> =>
    req(`/api/governance/sections/${sectionId}/lock`, { method: 'POST', body: JSON.stringify({ minutes }) }),
  unlockSection: (sectionId: string): Promise<any> =>
    req(`/api/governance/sections/${sectionId}/unlock`, { method: 'POST', body: '{}' }),
  /** `expectedVersion` is not optional: it is what stops two officers silently
   *  overwriting each other, and the server refuses a save without one. */
  saveSection: (sectionId: string, dto: { body: string; expectedVersion: number }): Promise<any> =>
    req(`/api/governance/sections/${sectionId}`, { method: 'PATCH', body: JSON.stringify(dto) }),

  versions: (id: string): Promise<any[]> => req(`/api/governance/reports/${id}/versions`),
  diff: (id: string, from: number, to: number): Promise<GovReportDiff> =>
    req(`/api/governance/reports/${id}/diff?from=${from}&to=${to}`),

  comments: (id: string): Promise<any[]> => req(`/api/governance/reports/${id}/comments`),
  addComment: (id: string, dto: { sectionId: string; body: string; kind?: string; parentId?: string }): Promise<any> =>
    req(`/api/governance/reports/${id}/comments`, { method: 'POST', body: JSON.stringify(dto) }),
  resolveComment: (commentId: string): Promise<any> =>
    req(`/api/governance/comments/${commentId}/resolve`, { method: 'POST', body: '{}' }),

  submit: (id: string): Promise<any> => req(`/api/governance/reports/${id}/submit`, { method: 'POST', body: '{}' }),
  decide: (approvalId: string, dto: { decision: string; note?: string }): Promise<any> =>
    req(`/api/governance/approvals/${approvalId}/decide`, { method: 'POST', body: JSON.stringify(dto) }),
  withdraw: (id: string, reason: string): Promise<any> =>
    req(`/api/governance/reports/${id}/withdraw`, { method: 'POST', body: JSON.stringify({ reason }) }),
  ready: (id: string): Promise<any> => req(`/api/governance/reports/${id}/ready`, { method: 'POST', body: '{}' }),
  signLateException: (dto: { reportId?: string; meetingId?: string; reason: string; kind?: string }): Promise<any> =>
    req('/api/governance/late-exceptions', { method: 'POST', body: JSON.stringify(dto) }),
  lateExceptions: (meetingId: string): Promise<any[]> => req(`/api/governance/meetings/${meetingId}/late-exceptions`),

  // ---- Meetings and agenda compilation (§7) --------------------------------
  meetingTypes: (): Promise<any[]> => req('/api/governance/meeting-types'),
  runningOrder: (meetingTypeId?: string): Promise<any[]> =>
    req(`/api/governance/running-order${meetingTypeId ? `?meetingTypeId=${meetingTypeId}` : ''}`),
  meetings: (q: Record<string, any> = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== '' && v != null) p.set(k, String(v));
    const qs = p.toString();
    return req(`/api/governance/meetings${qs ? `?${qs}` : ''}`);
  },
  /** How many meetings the same filters really match, rather than the 300 the
   *  register shows. 300 is two council terms, so this bites late and for good. */
  meetingsCount: (q: Record<string, any> = {}): Promise<RegisterCount> => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== '' && v != null) p.set(k, String(v));
    const qs = p.toString();
    return req(`/api/governance/meetings/count${qs ? `?${qs}` : ''}`);
  },
  meeting: (id: string): Promise<any> => req(`/api/governance/meetings/${id}`),
  createMeeting: (dto: any): Promise<any> => req('/api/governance/meetings', { method: 'POST', body: JSON.stringify(dto) }),
  updateMeeting: (id: string, dto: any): Promise<any> => req(`/api/governance/meetings/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  compile: (id: string): Promise<any> => req(`/api/governance/meetings/${id}/compile`, { method: 'POST', body: '{}' }),
  addItem: (id: string, dto: any): Promise<any> => req(`/api/governance/meetings/${id}/items`, { method: 'POST', body: JSON.stringify(dto) }),
  removeItem: (itemId: string, reason?: string): Promise<any> =>
    req(`/api/governance/items/${itemId}${reason ? `?reason=${encodeURIComponent(reason)}` : ''}`, { method: 'DELETE' }),
  giveNotice: (id: string): Promise<any> => req(`/api/governance/meetings/${id}/notice`, { method: 'POST', body: '{}' }),
  /** The running order (§7), and taking an item out of order in the chamber
   *  (§8). Send the items top to bottom; each may carry a `sectionCode` to move
   *  it between sections. After the agenda is published a `reason` is required
   *  and the change is recorded as an amended agenda. */
  reorderAgenda: (meetingId: string, dto: { order: Array<{ itemId: string; sectionCode?: string }>; reason?: string }): Promise<any> =>
    req(`/api/governance/meetings/${meetingId}/agenda-order`, { method: 'POST', body: JSON.stringify(dto) }),
  /** One councillor, or the whole chamber at once — `{ status, councillorIds }`
   *  or `{ attendance: [...] }`. The bulk form is what the start of a meeting
   *  needs; nine separate calls is nine chances to miss somebody. */
  setAttendance: (id: string, dto: any): Promise<any> => req(`/api/governance/meetings/${id}/attendance`, { method: 'POST', body: JSON.stringify(dto) }),
  openMeeting: (id: string): Promise<any> => req(`/api/governance/meetings/${id}/open`, { method: 'POST', body: '{}' }),
  closeMeeting: (id: string): Promise<any> => req(`/api/governance/meetings/${id}/close`, { method: 'POST', body: '{}' }),

  // ---- The chamber (§8) ----------------------------------------------------
  itemStatus: (itemId: string, dto: any): Promise<any> =>
    req(`/api/governance/items/${itemId}/status`, { method: 'POST', body: JSON.stringify(dto) }),
  markRecording: (itemId: string, offsetSeconds: number): Promise<any> =>
    req(`/api/governance/items/${itemId}/recording-mark`, { method: 'POST', body: JSON.stringify({ offsetSeconds }) }),
  recordResolution: (itemId: string, dto: any): Promise<any> =>
    req(`/api/governance/items/${itemId}/resolution`, { method: 'POST', body: JSON.stringify(dto) }),
  resolutions: (meetingId: string): Promise<any[]> => req(`/api/governance/meetings/${meetingId}/resolutions`),
  declareInterest: (dto: any): Promise<any> => req('/api/governance/interests', { method: 'POST', body: JSON.stringify(dto) }),
  interestRegister: (q: Record<string, any> = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== '' && v != null) p.set(k, String(v));
    const qs = p.toString();
    return req(`/api/governance/interest-register${qs ? `?${qs}` : ''}`);
  },
  /** How many declarations the same filters really match, rather than the 1,000 the
   *  register shows. Ordered newest first, so what the cap hides is the history a
   *  code-of-conduct question is actually about. */
  interestRegisterCount: (q: Record<string, any> = {}): Promise<RegisterCount> => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== '' && v != null) p.set(k, String(v));
    const qs = p.toString();
    return req(`/api/governance/interest-register/count${qs ? `?${qs}` : ''}`);
  },
  councillors: (all = false): Promise<any[]> => req(`/api/governance/councillors${all ? '?all=1' : ''}`),
  /**
   * WRITE A SEAT IN THE ELECTED MEMBERS REGISTER, AND WHY THE DIRECTION MATTERS.
   *
   * These two routes existed on the server with the whole of the direction rule
   * behind them and NOTHING in the product called them, so a
   * council could not record an election result at all and the rule could not be
   * met by anybody. MeetingService.saveCouncillor gates the four conditions
   * property.gov_serving_councillor_id tests — `isActive`, `termStart`, `termEnd`
   * and the customer link — but only IN THE WIDENING DIRECTION: re-activating a
   * seat, moving a term's start earlier, extending its end, clearing either
   * bound, or linking a customer record all need governance.confidential as well
   * as governance.edit, because a serving councillor reads the closed session of
   * every published meeting of the whole council. Deactivating a seat, shortening
   * a term and unlinking a customer need neither. Taking access away is never
   * harder than granting it, and the screen has to keep it that way.
   */
  saveCouncillor: (dto: any, id?: string): Promise<any> =>
    req(id ? `/api/governance/councillors/${id}` : '/api/governance/councillors',
      { method: id ? 'PATCH' : 'POST', body: JSON.stringify(dto) }),

  /* ---- Committees, and who sits on them (migration 0269) -------------------
   *
   * THE TWO RULINGS THIS SURFACE EXISTS TO CARRY, because they are the reason
   * these seven calls are not just another register:
   *
   *   1. A serving councillor may read the confidential pack of a published
   *      meeting of a committee they are a MEMBER of. Membership is therefore the
   *      entitlement — this is the register that grants and removes access to
   *      closed-session papers, and nothing else does.
   *   2. The MAYOR is an ex officio member of every committee whose
   *      `mayorExOfficio` is on, without appearing in any member list. The DEPUTY
   *      MAYOR is not: the Deputy gets the committees they are actually appointed
   *      to, like anybody else.
   *
   * `isEntitledNow` on a member row is computed by the server with the SAME date
   * test the councillor's pack route uses, so it is read rather than re-derived
   * here: a second copy of the rule in the browser is a screen that can disagree
   * with what the API actually does.
   *
   * THERE IS NO DELETE, and there must not be one. An appointment is ended by its
   * date, or closed at once by clearing `isCurrent`, because the question a
   * council has to answer afterwards is who was entitled to read this ON THE
   * NIGHT, and a deleted row cannot answer it. See committee.service.ts.
   *
   * Membership changes and `mayorExOfficio` need governance.confidential ON TOP
   * of governance.edit, enforced in the service: you should not be able to hand
   * out access to papers you are not allowed to read yourself. */
  /** The register. `all` includes the committees a council has wound up, whose
   *  membership is still the answer to a GIPA application about an old meeting. */
  committees: (all = false): Promise<any[]> => req(`/api/governance/committees${all ? '?all=1' : ''}`),
  /** One committee, with `members` — the ENDED appointments included. */
  committee: (id: string): Promise<any> => req(`/api/governance/committees/${id}`),
  createCommittee: (dto: any): Promise<{ id: string; code: string; ok: boolean }> =>
    req('/api/governance/committees', { method: 'POST', body: JSON.stringify(dto) }),
  updateCommittee: (id: string, dto: any): Promise<{ id: string; ok: boolean }> =>
    req(`/api/governance/committees/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  /** Record what a committee is COMPRISED OF, which is a records act rather than a
   *  governance one, and therefore has a route of its own.
   *
   *  FA450-07.01 keeps a report to Council as a State archive, and its own note
   *  limits it: a sub committee of Council is comprised of Council members only.
   *  Anything else falls to GA28-01, where the disposition runs from State archives
   *  down to destroy five years after the completed date. So whether a body has
   *  non-councillors on it is the fact the retention of every report to it turns on,
   *  and a records manager has to be able to record it and to be asked to prove it.
   *
   *  It is separate from `updateCommittee` because the person who answers it is not
   *  necessarily the person who maintains the committee: a records manager holding
   *  admin.config and no governance.edit can answer this and nothing else about the
   *  committee, which is exactly right and is why the server offers the narrower
   *  route. The screen reads `mayRecordComposition` from the server rather than
   *  deciding it here. */
  recordCommitteeComposition: (id: string, dto: any): Promise<{ id: string; ok: boolean }> =>
    req(`/api/governance/committees/${id}/composition`, { method: 'PATCH', body: JSON.stringify(dto) }),
  /** The membership register. `all` keeps the ended appointments, which is what
   *  the maintenance screen asks for; without it only the current ones come back. */
  committeeMembers: (id: string, all = false): Promise<any[]> =>
    req(`/api/governance/committees/${id}/members${all ? '?all=1' : ''}`),
  addCommitteeMember: (id: string, dto: any): Promise<{ id: string; ok: boolean }> =>
    req(`/api/governance/committees/${id}/members`, { method: 'POST', body: JSON.stringify(dto) }),
  /** Amend an appointment — and how one is ENDED: `endDate` for the last day it
   *  applies to, or `isCurrent: false` to close it at once. */
  updateCommitteeMember: (membershipId: string, dto: any): Promise<{ id: string; ok: boolean }> =>
    req(`/api/governance/committee-members/${membershipId}`, { method: 'PATCH', body: JSON.stringify(dto) }),

  // ---- Actions arising (§9) ------------------------------------------------
  actions: (q: Record<string, any> = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== '' && v != null) p.set(k, String(v));
    const qs = p.toString();
    return req(`/api/governance/actions${qs ? `?${qs}` : ''}`);
  },
  /** How many actions the same filters really match, and how many are overdue
   *  across all of them - the figure that goes in the quarterly report to the
   *  council, which a count of the visible 500 can only understate. */
  actionsCount: (q: Record<string, any> = {}): Promise<RegisterCount & { overdue: number }> => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== '' && v != null) p.set(k, String(v));
    const qs = p.toString();
    return req(`/api/governance/actions/count${qs ? `?${qs}` : ''}`);
  },
  myActions: (): Promise<any[]> => req('/api/governance/my-actions'),
  /** The count for `myActions`. Its own route, not `actionsCount` with a parameter:
   *  "mine" is resolved from the signed-in user on the server, so this is the only
   *  count that can describe the same rows that list returns. */
  myActionsCount: (): Promise<RegisterCount & { overdue: number }> => req('/api/governance/my-actions/count'),
  updateAction: (id: string, dto: any): Promise<any> => req(`/api/governance/actions/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),

  // ---- Minutes (§9) and the AI draft (§8.1) --------------------------------
  prepopulateMinutes: (meetingId: string): Promise<any> =>
    req(`/api/governance/meetings/${meetingId}/minutes/prepopulate`, { method: 'POST', body: '{}' }),
  minutes: (meetingId: string): Promise<any> => req(`/api/governance/meetings/${meetingId}/minutes`),
  minuteVersions: (meetingId: string): Promise<any[]> => req(`/api/governance/meetings/${meetingId}/minutes/versions`),
  /** Corrections made after publication: the previous wording, the new wording,
   *  who made it, why, and whether the public has seen it yet. */
  minuteAmendments: (meetingId: string): Promise<any[]> => req(`/api/governance/meetings/${meetingId}/minutes/amendments`),
  /** Once the minutes are published this needs an `amendmentReason`, and what it
   *  changes is the working copy — the public keeps reading the wording that was
   *  published until publishMinutes is called again. */
  saveMinuteItem: (itemId: string, dto: any): Promise<any> =>
    req(`/api/governance/minute-items/${itemId}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  /** The ONLY door from "drafted by a language model" to "the record", and it
   *  puts a governance officer's name on the item. */
  confirmAiDraft: (itemId: string, body?: string): Promise<any> =>
    req(`/api/governance/minute-items/${itemId}/confirm-draft`, { method: 'POST', body: JSON.stringify(body == null ? {} : { body }) }),
  confirmMinutes: (meetingId: string, dto: { atMeetingId: string; resolutionId?: string }): Promise<any> =>
    req(`/api/governance/meetings/${meetingId}/minutes/confirm`, { method: 'POST', body: JSON.stringify(dto) }),
  ingestTranscript: (meetingId: string, dto: { text: string; source?: string }): Promise<any> =>
    req(`/api/governance/meetings/${meetingId}/transcript`, { method: 'POST', body: JSON.stringify(dto) }),
  requestTranscription: (meetingId: string, dto: any = {}): Promise<any> =>
    req(`/api/governance/meetings/${meetingId}/transcript/request`, { method: 'POST', body: JSON.stringify(dto) }),
  collectTranscript: (transcriptId: string): Promise<any> => req(`/api/governance/transcripts/${transcriptId}/collect`, { method: 'POST' }),
  transcripts: (meetingId: string): Promise<any[]> => req(`/api/governance/meetings/${meetingId}/transcripts`),
  aiDraft: (meetingId: string, dto: any = {}): Promise<any> =>
    req(`/api/governance/meetings/${meetingId}/minutes/ai-draft`, { method: 'POST', body: JSON.stringify(dto) }),

  // ---- Publishing (§7, §9) -------------------------------------------------
  publishAgenda: (meetingId: string): Promise<any> =>
    req(`/api/governance/meetings/${meetingId}/publish-agenda`, { method: 'POST', body: '{}' }),
  publishMinutes: (meetingId: string): Promise<any> =>
    req(`/api/governance/meetings/${meetingId}/publish-minutes`, { method: 'POST', body: '{}' }),
  publications: (meetingId: string): Promise<any[]> => req(`/api/governance/meetings/${meetingId}/publications`),

  /** The business paper, opened in a new tab. `variant` is stated at the call
   *  site rather than defaulted here, so a screen can never open the
   *  confidential paper by leaving an argument off. */
  paperUrl: (meetingId: string, kind: 'business-paper' | 'agenda-print' | 'minutes-print', variant: 'public' | 'confidential') =>
    withToken(`${API_BASE}/api/governance/meetings/${meetingId}/${kind}?variant=${variant}`),
};

/** The public record. Anonymous endpoints, every one of them reading a public
 *  SQL view — see the header above. Nothing here needs, or sends, a session. */
export const govPublic = {
  meetings: (q: Record<string, any> = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== '' && v != null) p.set(k, String(v));
    const qs = p.toString();
    return req(`/api/portal/meetings${qs ? `?${qs}` : ''}`);
  },
  meeting: (id: string): Promise<any> => req(`/api/portal/meetings/${id}`),
  decisions: (q: Record<string, any> = {}): Promise<any[]> => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== '' && v != null) p.set(k, String(v));
    const qs = p.toString();
    return req(`/api/portal/decisions${qs ? `?${qs}` : ''}`);
  },
  decision: (id: string): Promise<any> => req(`/api/portal/decisions/${id}`),
};

/* =============================================================================
 * PROCESS MAPPING
 *
 * One export rather than several, because every route sits under /api/process
 * and behind one permission module. The shapes are deliberately `any`: the map
 * is metadata and the useful typing is on the server, where the validator runs.
 * ===========================================================================*/
const qs = (q: Record<string, any>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== '' && v != null && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export type ProcessFinding = {
  severity: 'error' | 'finding';
  code: string;
  message: string;
  stepRef?: string | null;
};

export const proc = {
  /* ---- exports -------------------------------------------------------------
   * URLs rather than fetches, because these open a download and a download is
   * the browser's job. Each one carries a short-lived, GET-only download
   * ticket: the session token must never be put in a URL, where it would reach
   * the server log, the browser history and any Referer header. Call
   * `ensureDownloadTicket()` before opening one.
   *
   * There is no SVG or PDF here on purpose. Those are made in the browser from
   * the diagram already on the screen, so that this product has ONE layout
   * rather than two that drift apart. See ProcessExport.tsx. */
  registerCsvUrl: (q: string) => withToken(`${API_BASE}/api/process/export/register.csv${q}`),
  registerXlsxUrl: (q: string) => withToken(`${API_BASE}/api/process/export/register.xlsx${q}`),
  versionXlsxUrl: (id: string) => withToken(`${API_BASE}/api/process/versions/${id}/export.xlsx`),
  versionBpmnUrl: (id: string) => withToken(`${API_BASE}/api/process/versions/${id}/export.bpmn`),

  // ---- register ------------------------------------------------------------
  list: (q: Record<string, any> = {}): Promise<any[]> => req(`/api/process/processes${qs(q)}`),
  get: (id: string): Promise<any> => req(`/api/process/processes/${id}`),
  create: (body: any): Promise<any> => req('/api/process/processes', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: string, body: any): Promise<any> => req(`/api/process/processes/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  retire: (id: string, reason: string): Promise<any> =>
    req(`/api/process/processes/${id}/retire`, { method: 'POST', body: JSON.stringify({ reason }) }),

  // ---- the whole-register views -------------------------------------------
  health: (): Promise<any> => req('/api/process/health'),
  continuity: (): Promise<any> => req('/api/process/continuity'),
  delegations: (): Promise<any[]> => req('/api/process/delegations'),
  records: (q: Record<string, any> = {}): Promise<any[]> => req(`/api/process/records${qs(q)}`),
  recordGaps: (authorityId?: string): Promise<any[]> => req(`/api/process/records/gaps${qs({ authorityId })}`),
  /** How big the gap in the map really is. A NSW functional retention authority runs
   *  to several thousand classes, so a council at the start of this work saw 500 of
   *  three thousand and read the gap as five times smaller than it is. */
  recordGapsCount: (authorityId?: string): Promise<RegisterCount> => req(`/api/process/records/gaps/count${qs({ authorityId })}`),
  forEntity: (entityCode: string, typeKey?: string): Promise<any[]> =>
    req(`/api/process/for-entity${qs({ entityCode, typeKey })}`),

  // ---- versions ------------------------------------------------------------
  version: (id: string): Promise<any> => req(`/api/process/versions/${id}`),
  newDraft: (processId: string, fromVersionId?: string): Promise<any> =>
    req(`/api/process/processes/${processId}/versions`, { method: 'POST', body: JSON.stringify({ fromVersionId }) }),
  updateVersion: (id: string, body: any): Promise<any> =>
    req(`/api/process/versions/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  discardDraft: (id: string): Promise<any> => req(`/api/process/versions/${id}`, { method: 'DELETE' }),
  validate: (id: string): Promise<{ findings: ProcessFinding[]; errorCount: number; findingCount: number; canPublish: boolean }> =>
    req(`/api/process/versions/${id}/validate`),
  publish: (id: string, changeNote: string): Promise<any> =>
    req(`/api/process/versions/${id}/publish`, { method: 'POST', body: JSON.stringify({ changeNote }) }),
  compare: (baseline: string, target: string): Promise<any> =>
    req(`/api/process/compare${qs({ baseline, target })}`),

  // ---- builder -------------------------------------------------------------
  saveLane: (versionId: string, body: any): Promise<any[]> =>
    req(`/api/process/versions/${versionId}/lanes`, { method: 'POST', body: JSON.stringify(body) }),
  deleteLane: (versionId: string, laneId: string): Promise<any> =>
    req(`/api/process/versions/${versionId}/lanes/${laneId}`, { method: 'DELETE' }),
  saveStep: (versionId: string, body: any): Promise<any> =>
    req(`/api/process/versions/${versionId}/steps`, { method: 'POST', body: JSON.stringify(body) }),
  deleteStep: (versionId: string, stepId: string): Promise<any> =>
    req(`/api/process/versions/${versionId}/steps/${stepId}`, { method: 'DELETE' }),
  moveStep: (versionId: string, stepId: string, direction: 'up' | 'down'): Promise<any[]> =>
    req(`/api/process/versions/${versionId}/steps/${stepId}/move`, { method: 'POST', body: JSON.stringify({ direction }) }),
  saveTransition: (versionId: string, body: any): Promise<any[]> =>
    req(`/api/process/versions/${versionId}/transitions`, { method: 'POST', body: JSON.stringify(body) }),
  deleteTransition: (versionId: string, id: string): Promise<any> =>
    req(`/api/process/versions/${versionId}/transitions/${id}`, { method: 'DELETE' }),
  saveStepRecord: (versionId: string, body: any): Promise<any[]> =>
    req(`/api/process/versions/${versionId}/records`, { method: 'POST', body: JSON.stringify(body) }),
  deleteStepRecord: (versionId: string, id: string): Promise<any> =>
    req(`/api/process/versions/${versionId}/records/${id}`, { method: 'DELETE' }),

  // ---- dependencies, links, reviews ---------------------------------------
  saveDependency: (processId: string, body: any): Promise<any[]> =>
    req(`/api/process/processes/${processId}/dependencies`, { method: 'POST', body: JSON.stringify(body) }),
  deleteDependency: (processId: string, id: string): Promise<any> =>
    req(`/api/process/processes/${processId}/dependencies/${id}`, { method: 'DELETE' }),
  saveLink: (processId: string, body: any): Promise<any[]> =>
    req(`/api/process/processes/${processId}/links`, { method: 'POST', body: JSON.stringify(body) }),
  deleteLink: (processId: string, id: string): Promise<any> =>
    req(`/api/process/processes/${processId}/links/${id}`, { method: 'DELETE' }),
  saveReview: (processId: string, body: any): Promise<any> =>
    req(`/api/process/processes/${processId}/reviews`, { method: 'POST', body: JSON.stringify(body) }),

  // ---- runs ----------------------------------------------------------------
  runs: (q: Record<string, any> = {}): Promise<any[]> => req(`/api/process/runs${qs(q)}`),
  /** How many runs the same filters really match, and how many are still running,
   *  rather than the 500 the register shows. */
  runsCount: (q: Record<string, any> = {}): Promise<RegisterCount & { running: number }> => req(`/api/process/runs/count${qs(q)}`),
  overdueRuns: (): Promise<any[]> => req('/api/process/runs/overdue'),
  run: (id: string): Promise<any> => req(`/api/process/runs/${id}`),
  startRun: (processId: string, body: any = {}): Promise<any> =>
    req(`/api/process/processes/${processId}/runs`, { method: 'POST', body: JSON.stringify(body) }),
  advanceRun: (id: string, body: any): Promise<any> =>
    req(`/api/process/runs/${id}/advance`, { method: 'POST', body: JSON.stringify(body) }),
  assignRun: (id: string, body: any): Promise<any> =>
    req(`/api/process/runs/${id}/assign`, { method: 'POST', body: JSON.stringify(body) }),
  cancelRun: (id: string, reason: string): Promise<any> =>
    req(`/api/process/runs/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }),

  /* ---- with help ------------------------------------------------------------
   * Every one of these fills in a DRAFT. None of them publishes, and there is
   * no route here that takes a published version. See process.ai.service.ts. */
  aiDraft: (versionId: string, body: { text: string; replace?: boolean; source?: 'description' | 'procedure' }): Promise<any> =>
    req(`/api/process/versions/${versionId}/ai/draft`, { method: 'POST', body: JSON.stringify(body) }),
  aiRecords: (versionId: string): Promise<any> => req(`/api/process/versions/${versionId}/ai/records`),
  aiFutureState: (processId: string, reviewId: string): Promise<any> =>
    req(`/api/process/processes/${processId}/ai/future-state`, { method: 'POST', body: JSON.stringify({ reviewId }) }),
};

/* =============================================================================
 * MESSAGE TEMPLATES — the council's own wording for the notices it sends.
 *
 * Separate from the `documentTemplates` calls above, which are the letter
 * library. They live on one screen and are two different artefacts: a letter has
 * no subject line and no short form, and a notice is built from blocks rather
 * than free HTML. See migration 0259 for the argument.
 * ===========================================================================*/
/* =============================================================================
 * KERBSIDE COLLECTIONS - which bin goes out, and when.
 *
 * Separate from the bulky-waste booking calls above, which are a different
 * thing entirely: those book a one-off pickup, these describe the round.
 * ===========================================================================*/
export const kerbside = {
  binTypes: (activeOnly = false): Promise<any[]> => req(`/api/waste/bin-types${activeOnly ? '?activeOnly=1' : ''}`),
  saveBinType: (b: any): Promise<any[]> => req('/api/waste/bin-types', { method: 'POST', body: JSON.stringify(b) }),
  removeBinType: (id: string) => req(`/api/waste/bin-types/${id}`, { method: 'DELETE' }),

  serviceTypes: (): Promise<any[]> => req('/api/waste/service-types'),
  saveServiceType: (b: any): Promise<any[]> => req('/api/waste/service-types', { method: 'POST', body: JSON.stringify(b) }),
  saveServiceBin: (id: string, b: any): Promise<any[]> =>
    req(`/api/waste/service-types/${id}/bins`, { method: 'POST', body: JSON.stringify(b) }),
  removeServiceBin: (id: string, binId: string) =>
    req(`/api/waste/service-types/${id}/bins/${binId}`, { method: 'DELETE' }),

  zones: (): Promise<any[]> => req('/api/waste/zones'),
  saveZone: (b: any): Promise<any[]> => req('/api/waste/zones', { method: 'POST', body: JSON.stringify(b) }),
  removeZone: (id: string) => req(`/api/waste/zones/${id}`, { method: 'DELETE' }),

  coverage: (): Promise<any> => req('/api/waste/collection-coverage'),
  /** A street, suburb or property by name, with how many properties are on it
   *  and how many already have a service. An officer has a contractor's run
   *  sheet, not a uuid. */
  places: (kind: 'street' | 'suburb' | 'property', q: string): Promise<any[]> =>
    req(`/api/waste/collection-places${qs({ kind, q })}`),
  /** ALWAYS with dryRun first. There is no undo, and the assignment it replaces
   *  was not history, it was the answer. */
  assign: (b: any): Promise<any> => req('/api/waste/assign-collections', { method: 'POST', body: JSON.stringify(b) }),
  unassign: (propertyId: string) => req(`/api/waste/assign-collections/${propertyId}`, { method: 'DELETE' }),

  changes: (from?: string): Promise<any[]> => req(`/api/waste/collection-changes${from ? `?from=${from}` : ''}`),
  saveChange: (b: any): Promise<any[]> => req('/api/waste/collection-changes', { method: 'POST', body: JSON.stringify(b) }),
  removeChange: (id: string) => req(`/api/waste/collection-changes/${id}`, { method: 'DELETE' }),
  applyHolidays: (b: any): Promise<any> =>
    req('/api/waste/collection-changes/apply-holidays', { method: 'POST', body: JSON.stringify(b) }),

  forProperty: (id: string, from?: string, to?: string): Promise<any> =>
    req(`/api/waste/collections/property/${id}${qs({ from, to })}`),
  forZone: (id: string, from?: string, to?: string): Promise<any> =>
    req(`/api/waste/collections/zone/${id}${qs({ from, to })}`),
};

export const messaging = {
  /** Every event a resident can be told about, its merge fields, and whether
   *  this council has written wording for it. */
  events: (): Promise<any[]> => req('/api/messaging/events'),
  template: (id: string): Promise<any> => req(`/api/messaging/templates/${id}`),
  save: (body: any): Promise<any> => req('/api/messaging/templates', { method: 'POST', body: JSON.stringify(body) }),
  remove: (id: string): Promise<any> => req(`/api/messaging/templates/${id}`, { method: 'DELETE' }),
  /** Rendered by the code that will send it, against the event's sample values. */
  preview: (body: any): Promise<any> => req('/api/messaging/preview', { method: 'POST', body: JSON.stringify(body) }),
  /** The council's letterhead: its crest above every email and its contact
   *  details below. One setting for the whole product, not per template. */
  letterhead: (): Promise<any> => req('/api/messaging/letterhead'),
  saveLetterhead: (body: any): Promise<any> =>
    req('/api/messaging/letterhead', { method: 'POST', body: JSON.stringify(body) }),
  test: (body: any): Promise<any> => req('/api/messaging/test', { method: 'POST', body: JSON.stringify(body) }),
};

/** The property as the hub, one name and address register, rating reviews (M04). */
export function propertySummary(id: string): Promise<any> { return req(`/api/hub/properties/${encodeURIComponent(id)}/summary`); }
export function addressAlignment(state?: string): Promise<any> { return req(`/api/hub/addresses${state ? `?state=${encodeURIComponent(state)}` : ''}`); }
export function loadRegistryAddresses(rows: any[], source: string): Promise<any> { return req('/api/hub/addresses/registry', { method: 'POST', body: JSON.stringify({ rows, source }) }); }
export function checkAddresses(propertyId?: string): Promise<any> { return req('/api/hub/addresses/check', { method: 'POST', body: JSON.stringify(propertyId ? { propertyId } : {}) }); }
export function acceptAddress(propertyId: string, reason: string): Promise<any> { return req(`/api/hub/addresses/${encodeURIComponent(propertyId)}/accept`, { method: 'PATCH', body: JSON.stringify({ reason }) }); }
export function narMatches(kind: 'creditor' | 'employee', id: string): Promise<any> { return req(`/api/nar/${kind}/${encodeURIComponent(id)}/matches`); }
export function narLink(kind: 'creditor' | 'employee', id: string, customerId: string | null): Promise<any> { return req(`/api/nar/${kind}/${encodeURIComponent(id)}/link`, { method: 'POST', body: JSON.stringify({ customerId }) }); }
export function customerRoles(id: string): Promise<any> { return req(`/api/nar/customers/${encodeURIComponent(id)}/roles`); }
export function ratingReviews(status?: string): Promise<any[]> { return req(`/api/rating-reviews${status ? `?status=${encodeURIComponent(status)}` : ''}`); }
export function raiseRatingReview(propertyId: string, reason: string): Promise<any> { return req('/api/rating-reviews', { method: 'POST', body: JSON.stringify({ propertyId, reason }) }); }
export function resolveRatingReview(id: string, status: 'changed' | 'no_change', outcome: string): Promise<any> { return req(`/api/rating-reviews/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status, outcome }) }); }
/** Ask the shell to open a module (a property summary section, a role on the register). */
export function openModule(nav: string) { try { window.dispatchEvent(new CustomEvent('lgerp:open-module', { detail: { nav } })); } catch { /* no window */ } }

/** The council's ArcGIS layers and selection by drawn area (WP14.03, WP14.10, WP14.11). */
export function gisLayers(): Promise<any> { return req('/api/gis/layers'); }
export function saveGisLayer(dto: any): Promise<any> { return req('/api/gis/layers', { method: 'POST', body: JSON.stringify(dto) }); }
export function removeGisLayer(key: string): Promise<any> { return req(`/api/gis/layers/${encodeURIComponent(key)}`, { method: 'DELETE' }); }
export function gisLayerFeatures(key: string, bbox: string): Promise<any> { return req(`/api/gis/layers/${encodeURIComponent(key)}/features?bbox=${encodeURIComponent(bbox)}`); }
export function gisSelect(polygon: Array<[number, number]>, layers: string[]): Promise<any> { return req('/api/gis/layers/select', { method: 'POST', body: JSON.stringify({ polygon, layers }) }); }
export function gisSync(key: string, direction: 'pull' | 'push', dryRun: boolean): Promise<any> { return req(`/api/gis/layers/${encodeURIComponent(key)}/sync`, { method: 'POST', body: JSON.stringify({ direction, dryRun }) }); }
export function ratingReviewSettings(): Promise<any> { return req('/api/rating-reviews/settings'); }
export function saveRatingReviewSettings(dto: any): Promise<any> { return req('/api/rating-reviews/settings', { method: 'PATCH', body: JSON.stringify(dto) }); }
/** The trust register (WP14.01, WP14.05). */
export function trustHoldings(status?: string): Promise<any> { return req(`/api/trust${status ? `?status=${encodeURIComponent(status)}` : ''}`); }
export function addTrustHolding(dto: any): Promise<any> { return req('/api/trust', { method: 'POST', body: JSON.stringify(dto) }); }
export function closeTrustHolding(id: string, dto: any): Promise<any> { return req(`/api/trust/${encodeURIComponent(id)}/close`, { method: 'PATCH', body: JSON.stringify(dto) }); }
export function syncTrust(): Promise<any> { return req('/api/trust/sync', { method: 'POST', body: '{}' }); }
/** The trust module (M07 WP02.04 to .07, .09, .10, .15, .16, .24). */
export const trustApi = {
  categories: () => req('/api/trust/categories'),
  saveCategory: (b: any) => req('/api/trust/categories', { method: 'PUT', body: JSON.stringify(b) }),
  saveType: (b: any) => req('/api/trust/types', { method: 'PUT', body: JSON.stringify(b) }),
  historical: (lines: any[]) => req('/api/trust/historical', { method: 'POST', body: JSON.stringify({ lines }) }),
  listing: (q: { categoryId?: string; status?: string } = {}) => req(`/api/trust/listing?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as any).toString()}`),
  listingXlsxUrl: () => withToken(`${API_BASE}/api/trust/listing.xlsx`),
  reconciliation: () => req('/api/trust/reconciliation'),
  refunds: () => req('/api/trust/refunds'),
  refundDefaults: (id: string) => req(`/api/trust/${id}/refund-defaults`),
  requestRefund: (id: string, b: any) => req(`/api/trust/${id}/refunds`, { method: 'POST', body: JSON.stringify(b) }),
  confirmBank: (id: string, b: any) => req(`/api/trust/refunds/${id}/confirm-bank`, { method: 'POST', body: JSON.stringify(b) }),
  approveRefund: (id: string) => req(`/api/trust/refunds/${id}/approve`, { method: 'POST', body: '{}' }),
  declineRefund: (id: string, b: any) => req(`/api/trust/refunds/${id}/decline`, { method: 'POST', body: JSON.stringify(b) }),
  postInterest: (id: string, b: any) => req(`/api/trust/${id}/interest`, { method: 'POST', body: JSON.stringify(b) }),
};

/* ---- M05: journals, closing, reconciliations, GST exceptions and FBT ---------- */
export function finJournalCategories(): Promise<any[]> { return req('/api/finance/journal-categories'); }
export function journalConfirmationUrl(id: string) { return withToken(`${API_BASE}/api/finance/journals/${encodeURIComponent(id)}/confirmation`); }
export function openJournalConfirmation(id: string) { try { window.open(journalConfirmationUrl(id), '_blank', 'noopener'); } catch { /* blocked */ } }
export function closingRules(): Promise<any[]> { return req('/api/closing/module-rules'); }
export function saveClosingRule(module: string, dto: any): Promise<any> { return req(`/api/closing/module-rules/${encodeURIComponent(module)}`, { method: 'PATCH', body: JSON.stringify(dto) }); }
export function periodModules(id: string): Promise<any> { return req(`/api/closing/periods/${encodeURIComponent(id)}`); }
export function periodChecklist(id: string): Promise<any> { return req(`/api/closing/periods/${encodeURIComponent(id)}/checklist`); }
export function periodLog(id: string): Promise<any[]> { return req(`/api/closing/periods/${encodeURIComponent(id)}/log`); }
export function closePeriod(id: string): Promise<any> { return req(`/api/closing/periods/${encodeURIComponent(id)}/close`, { method: 'POST', body: '{}' }); }
export function rolloverPeriod(id: string): Promise<any> { return req(`/api/closing/periods/${encodeURIComponent(id)}/rollover`, { method: 'POST', body: '{}' }); }
export function reopenPeriod(id: string, module?: string): Promise<any> { return req(`/api/closing/periods/${encodeURIComponent(id)}/reopen`, { method: 'POST', body: JSON.stringify(module ? { module } : {}) }); }
export function reconDashboard(): Promise<any> { return req('/api/closing/reconciliations'); }
export function reconRegister(module?: string): Promise<any[]> { return req(`/api/closing/reconciliations/register${module ? `?module=${encodeURIComponent(module)}` : ''}`); }
export function reconPrepare(module: string, explanation: string): Promise<any> { return req(`/api/closing/reconciliations/${encodeURIComponent(module)}/prepare`, { method: 'POST', body: JSON.stringify({ explanation }) }); }
export function reconSign(id: string): Promise<any> { return req(`/api/closing/reconciliations/signoffs/${encodeURIComponent(id)}/sign`, { method: 'POST', body: '{}' }); }
export function reconSchedule(module: string, dto: any): Promise<any> { return req(`/api/closing/reconciliations/${encodeURIComponent(module)}/schedule`, { method: 'PATCH', body: JSON.stringify(dto) }); }
export function moduleTrialBalance(module: string): Promise<any> { return req(`/api/closing/trial-balance/${encodeURIComponent(module)}`); }
export function moduleTrialBalanceCsvUrl(module: string) { return withToken(`${API_BASE}/api/closing/trial-balance/${encodeURIComponent(module)}/csv`); }
export function gstExceptions(from: string, to: string): Promise<any> { return req(`/api/tax/gst-exceptions?${new URLSearchParams({ from, to }).toString()}`); }
export function gstExceptionsCsvUrl(from: string, to: string) { return withToken(`${API_BASE}/api/tax/gst-exceptions/csv?${new URLSearchParams({ from, to }).toString()}`); }
export function fbtYears(): Promise<any[]> { return req('/api/tax/fbt/years'); }
export function fbtCalculation(yearEnd?: string): Promise<any> { return req(`/api/tax/fbt${yearEnd ? `?yearEnd=${encodeURIComponent(yearEnd)}` : ''}`); }
export function fbtSaveBenefit(dto: any): Promise<any> { return req('/api/tax/fbt/benefits', { method: 'POST', body: JSON.stringify(dto) }); }
export function fbtRemoveBenefit(id: string): Promise<any> { return req(`/api/tax/fbt/benefits/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
export function fbtReturnCsvUrl(yearEnd: string) { return withToken(`${API_BASE}/api/tax/fbt/return/csv?yearEnd=${encodeURIComponent(yearEnd)}`); }
/** Push notifications on a staff member's own devices (WF-E7). */
export function staffPushConfig(): Promise<any> { return req('/api/staff-push/config'); }
export function staffPushDevices(): Promise<any[]> { return req('/api/staff-push/devices'); }
export function staffPushSubscribe(dto: any): Promise<any> { return req('/api/staff-push/subscribe', { method: 'POST', body: JSON.stringify(dto) }); }
export function staffPushUnsubscribe(endpoint: string): Promise<any> { return req('/api/staff-push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) }); }
export function staffPushRemove(id: string): Promise<any> { return req(`/api/staff-push/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
export function staffPushTest(): Promise<any> { return req('/api/staff-push/test', { method: 'POST', body: '{}' }); }
/** The SMS provider (BR-E03). */
export function smsSettings(): Promise<any> { return req('/api/sms/settings'); }
export function saveSmsSettings(dto: any): Promise<any> { return req('/api/sms/settings', { method: 'PATCH', body: JSON.stringify(dto) }); }
export function smsTest(to: string): Promise<any> { return req('/api/sms/test', { method: 'POST', body: JSON.stringify({ to }) }); }
/* Microsoft 365 calendars and SharePoint (WP17.15). */
export function m365Settings(): Promise<any> { return req('/api/m365/settings'); }
export function saveM365Settings(b: any): Promise<any> { return req('/api/m365/settings', { method: 'PATCH', body: JSON.stringify(b) }); }
export function m365Test(): Promise<any> { return req('/api/m365/test', { method: 'POST', body: '{}' }); }
export function m365Status(): Promise<any> { return req('/api/m365/status'); }
export function retrySharePoint(): Promise<any> { return req('/api/attachments/sharepoint-retry', { method: 'POST', body: '{}' }); }
/** Exports for another finance system (BR-E04). */
export function ledgerExportProfiles(): Promise<any> { return req('/api/ledger-exports'); }
export function ledgerExportRuns(code: string): Promise<any[]> { return req(`/api/ledger-exports/${encodeURIComponent(code)}/runs`); }
export function ledgerExportFileUrl(code: string, from?: string, to?: string) { return withToken(`${API_BASE}/api/ledger-exports/${encodeURIComponent(code)}/file?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString()}`); }

/* ---- CRM: service levels, complaints, who viewed, letters (CRM-03/02/13/05) ---- */
const crmQs = (q: Record<string, any> = {}) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v)); const s = p.toString(); return s ? `?${s}` : ''; };
const crmPost = (path: string, b?: any) => req(path, { method: 'POST', body: JSON.stringify(b ?? {}) });
export const sla = {
  config: (): Promise<any> => req('/api/sr/sla/config'),
  preview: (q: any): Promise<any> => req(`/api/sr/sla/preview${crmQs(q)}`),
  report: (q: any): Promise<any> => req(`/api/sr/sla/report${crmQs(q)}`),
  forRequest: (id: string): Promise<any> => req(`/api/sr/sla/requests/${id}`),
  saveCalendar: (b: any): Promise<any> => crmPost('/api/sr/sla/calendars', b),
  addClosure: (calId: string, b: any): Promise<any> => crmPost(`/api/sr/sla/calendars/${calId}/closures`, b),
  deleteClosure: (id: string): Promise<any> => req(`/api/sr/sla/closures/${id}`, { method: 'DELETE' }),
  savePolicy: (b: any): Promise<any> => crmPost('/api/sr/sla/policies', b),
  deletePolicy: (id: string): Promise<any> => req(`/api/sr/sla/policies/${id}`, { method: 'DELETE' }),
  saveSettings: (b: any): Promise<any> => crmPost('/api/sr/sla/settings', b),
  saveRule: (b: any): Promise<any> => crmPost('/api/sr/sla/rules', b),
  deleteRule: (id: string): Promise<any> => req(`/api/sr/sla/rules/${id}`, { method: 'DELETE' }),
  stopsClock: (statusId: string, stopsClock: boolean): Promise<any> => crmPost(`/api/sr/sla/statuses/${statusId}/stops-clock`, { stopsClock }),
  sweep: (): Promise<any> => crmPost('/api/sr/sla/sweep'),
};
export const complaints = {
  config: (): Promise<any> => req('/api/complaints/config'),
  staff: (): Promise<any[]> => req('/api/complaints/staff'),
  list: (q: any = {}): Promise<any> => req(`/api/complaints${crmQs(q)}`),
  get: (id: string): Promise<any> => req(`/api/complaints/${id}`),
  report: (q: any = {}): Promise<any> => req(`/api/complaints/report${crmQs(q)}`),
  create: (b: any): Promise<any> => crmPost('/api/complaints', b),
  update: (id: string, b: any): Promise<any> => req(`/api/complaints/${id}`, { method: 'PATCH', body: JSON.stringify(b) }),
  acknowledge: (id: string): Promise<any> => crmPost(`/api/complaints/${id}/acknowledge`),
  stage: (id: string, b: any): Promise<any> => crmPost(`/api/complaints/${id}/stage`, b),
  outcome: (id: string, b: any): Promise<any> => crmPost(`/api/complaints/${id}/outcome`, b),
  sendOutcome: (id: string): Promise<any> => crmPost(`/api/complaints/${id}/send-outcome`),
  note: (id: string, b: any): Promise<any> => crmPost(`/api/complaints/${id}/notes`, b),
  action: (id: string, b: any): Promise<any> => crmPost(`/api/complaints/${id}/actions`, b),
  review: (id: string, b: any): Promise<any> => crmPost(`/api/complaints/${id}/review`, b),
  refer: (id: string, b: any): Promise<any> => crmPost(`/api/complaints/${id}/refer`, b),
  access: (id: string, userId: string, grant: boolean): Promise<any> => crmPost(`/api/complaints/${id}/access`, { userId, grant }),
  saveCategory: (b: any): Promise<any> => crmPost('/api/complaints/config/categories', b),
  saveStage: (code: string, b: any): Promise<any> => crmPost(`/api/complaints/config/stages/${code}`, b),
  saveBody: (b: any): Promise<any> => crmPost('/api/complaints/config/bodies', b),
  saveSettings: (b: any): Promise<any> => crmPost('/api/complaints/config/settings', b),
};
export const recordViews = {
  forRecord: (entity: string, recordId: string): Promise<any> => req(`/api/record-views${crmQs({ entity, recordId })}`),
  report: (q: any = {}): Promise<any> => req(`/api/privacy/record-views${crmQs(q)}`),
  settings: (): Promise<any> => req('/api/privacy/record-views/settings'),
  saveSettings: (b: any): Promise<any> => crmPost('/api/privacy/record-views/settings', b),
};
export const letters = {
  fields: (entity: string): Promise<any> => req(`/api/letters/fields${crmQs({ entity })}`),
  templates: (entity?: string): Promise<any> => req(`/api/letters/templates${crmQs({ entity })}`),
  versions: (id: string): Promise<any> => req(`/api/letters/templates/${id}/versions`),
  save: (b: any): Promise<any> => crmPost('/api/letters/templates', b),
  preview: (b: any): Promise<any> => crmPost('/api/letters/preview', b),
  send: (b: any): Promise<any> => crmPost('/api/letters/send', b),
  sent: (entity: string, recordId: string): Promise<any> => req(`/api/letters/sent${crmQs({ entity, recordId })}`),
};
export const crm2 = {
  search: (q: string, entity?: string): Promise<any> => req(`/api/sr/search${crmQs({ q, entity })}`),
  searchStatus: (): Promise<any> => req('/api/sr/search/status'),
  suggestReply: (entity: string, id: string): Promise<any> => crmPost('/api/sr/assist/reply', { entity, id }),
  aiFeatures: (): Promise<any> => req('/api/sr/ai-features'),
  saveAiFeatures: (b: any): Promise<any> => crmPost('/api/sr/ai-features', b),
  triageQueue: (scope?: string): Promise<any[]> => req(`/api/sr/triage${crmQs({ scope })}`),
  triageReport: (): Promise<any> => req('/api/sr/triage/report'),
  triageSettings: (): Promise<any> => req('/api/sr/triage/settings'),
  saveTriageSettings: (b: any): Promise<any> => crmPost('/api/sr/triage/settings', b),
  triageOne: (id: string): Promise<any> => req(`/api/sr/triage/${id}`),
  triageDecide: (id: string, fields: any): Promise<any> => crmPost(`/api/sr/triage/${id}/decide`, { fields }),
  kbCommunity: (id: string): Promise<any> => req(`/api/kb/articles/${id}/community`),
  saveKbCommunity: (id: string, b: any): Promise<any> => crmPost(`/api/kb/articles/${id}/community`, b),
  kbFeedback: (): Promise<any[]> => req('/api/kb/community-feedback'),
  statePacks: (): Promise<any> => req('/api/config/state-packs'),
  loadStatePack: (state: string): Promise<any> => crmPost(`/api/config/state-packs/${state}/load`),
};
export const surveys = {
  config: (): Promise<any> => req('/api/sr/surveys/config'),
  list: (q: any): Promise<any> => req(`/api/sr/surveys${crmQs(q)}`),
  report: (q: any): Promise<any> => req(`/api/sr/surveys/report${crmQs(q)}`),
  followups: (status?: string): Promise<any[]> => req(`/api/sr/surveys/followups${crmQs({ status })}`),
  followupDone: (id: string, note: string): Promise<any> => crmPost(`/api/sr/surveys/followups/${id}/done`, { note }),
  forRequest: (id: string): Promise<any> => req(`/api/sr/surveys/requests/${id}`),
  forCustomer: (id: string): Promise<any[]> => req(`/api/sr/surveys/customers/${id}`),
  sendNow: (id: string): Promise<any> => crmPost(`/api/sr/surveys/requests/${id}/send`),
  saveSettings: (b: any): Promise<any> => crmPost('/api/sr/surveys/settings', b),
  saveQuestion: (b: any): Promise<any> => crmPost('/api/sr/surveys/questions', b),
  saveType: (id: string, b: any): Promise<any> => crmPost(`/api/sr/surveys/types/${id}`, b),
  setLeader: (id: string, leaderUserId: string | null): Promise<any> => crmPost(`/api/sr/surveys/teams/${id}/leader`, { leaderUserId }),
};
export const assistantStaff = {
  handoffs: (): Promise<any[]> => req('/api/sr/assistant/handoffs'),
  handled: (id: string, note: string): Promise<any> => crmPost(`/api/sr/assistant/handoffs/${id}/handled`, { note }),
  summary: (customerId: string): Promise<any> => req(`/api/sr/assistant/customers/${customerId}/summary`),
};
export const privacyNotices = {
  list: (): Promise<any> => req('/api/privacy/notices'),
  save: (context: string, body: string): Promise<any> => crmPost(`/api/privacy/notices/${context}`, { body }),
};
export const emailIn = {
  config: (): Promise<any> => req('/api/sr/email-in/config'),
  log: (outcome?: string): Promise<any[]> => req(`/api/sr/email-in/log${crmQs({ outcome })}`),
  saveMailbox: (b: any): Promise<any> => crmPost('/api/sr/email-in/mailboxes', b),
  saveSettings: (b: any): Promise<any> => crmPost('/api/sr/email-in/settings', b),
  poll: (): Promise<any> => crmPost('/api/sr/email-in/poll'),
  reply: (id: string, message: string): Promise<any> => crmPost(`/api/sr/email-in/requests/${id}/reply`, { message }),
};
export const webhooks = {
  list: (): Promise<any> => req('/api/integrations/webhooks'),
  save: (b: any): Promise<any> => crmPost('/api/integrations/webhooks', b),
  remove: (id: string): Promise<any> => req(`/api/integrations/webhooks/${id}`, { method: 'DELETE' }),
  ping: (id: string): Promise<any> => crmPost(`/api/integrations/webhooks/${id}/ping`),
  deliveries: (q: any = {}): Promise<any[]> => req(`/api/integrations/webhooks/deliveries${crmQs(q)}`),
  redeliver: (id: string): Promise<any> => crmPost(`/api/integrations/webhooks/deliveries/${id}/redeliver`),
};
/* Outside connections (ML-02 to ML-05, 13b). */
export const connections = {
  list: (): Promise<any[]> => req('/api/connections'),
  save: (code: string, b: any): Promise<any> => crmPost(`/api/connections/${code}`, b),
  test: (code: string): Promise<any> => crmPost(`/api/connections/${code}/test`),
  messages: (q: any = {}): Promise<any[]> => req(`/api/connections/messages/list${crmQs(q)}`),
  forSubject: (type: string, id: string): Promise<any[]> => req(`/api/connections/messages/for/${type}/${id}`),
  retry: (id: string): Promise<any> => crmPost(`/api/connections/messages/${id}/retry`),
  cancel: (id: string): Promise<any> => crmPost(`/api/connections/messages/${id}/cancel`),
  registryFile: (): Promise<any> => req('/api/companion-animals/registry-file'),
};
export const cc = {
  config: (): Promise<any> => req('/api/cc/config'),
  saveConfig: (b: any): Promise<any> => crmPost('/api/cc/config', b),
  test: (): Promise<any> => crmPost('/api/cc/config/test'),
  pop: (q: any): Promise<any> => req(`/api/cc/pop${crmQs(q)}`),
  calls: (customerId?: string): Promise<any[]> => req(`/api/cc/calls${crmQs({ customerId })}`),
  call: (id: string): Promise<any> => req(`/api/cc/calls/${id}`),
  report: (q: any): Promise<any> => req(`/api/cc/report${crmQs(q)}`),
  setCustomer: (id: string, customerId: string): Promise<any> => crmPost(`/api/cc/calls/${id}/customer`, { customerId }),
  createRequest: (id: string, b: any): Promise<any> => crmPost(`/api/cc/calls/${id}/request`, b),
  linkRequest: (id: string, requestId: string): Promise<any> => crmPost(`/api/cc/calls/${id}/link`, { requestId }),
  wrapUp: (id: string, note: string): Promise<any> => crmPost(`/api/cc/calls/${id}/wrap-up`, { note }),
  end: (id: string): Promise<any> => crmPost(`/api/cc/calls/${id}/end`),
  dial: (number: string): Promise<any> => crmPost('/api/cc/dial', { number }),
};

/* ---- 13c: Integrated Planning and Reporting (ML-26) and field inspections (ML-27) ---- */
export const ipr = {
  plans: (): Promise<any[]> => req('/api/ipr/plans'),
  savePlan: (b: any): Promise<any> => crmPost('/api/ipr/plans', b),
  plan: (id: string): Promise<any> => req(`/api/ipr/plans/${encodeURIComponent(id)}`),
  parents: (level: string): Promise<any[]> => req(`/api/ipr/parents/${encodeURIComponent(level)}`),
  saveItem: (planId: string, b: any): Promise<any> => crmPost(`/api/ipr/plans/${encodeURIComponent(planId)}/items`, b),
  deleteItem: (id: string): Promise<any> => req(`/api/ipr/items/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  saveMeasure: (itemId: string, b: any): Promise<any> => crmPost(`/api/ipr/items/${encodeURIComponent(itemId)}/measures`, b),
  savePeriod: (planId: string, b: any): Promise<any> => crmPost(`/api/ipr/plans/${encodeURIComponent(planId)}/periods`, b),
  saveProgress: (periodId: string, itemId: string, b: any): Promise<any> => req(`/api/ipr/periods/${encodeURIComponent(periodId)}/progress/${encodeURIComponent(itemId)}`, { method: 'PUT', body: JSON.stringify(b) }),
  saveActual: (periodId: string, measureId: string, b: any): Promise<any> => req(`/api/ipr/periods/${encodeURIComponent(periodId)}/actuals/${encodeURIComponent(measureId)}`, { method: 'PUT', body: JSON.stringify(b) }),
  closePeriod: (periodId: string): Promise<any> => crmPost(`/api/ipr/periods/${encodeURIComponent(periodId)}/close`),
  report: (planId: string, periodId: string, format?: string): Promise<any> => req(`/api/ipr/plans/${encodeURIComponent(planId)}/periods/${encodeURIComponent(periodId)}/report${crmQs({ format })}`),
};
export const field = {
  worklist: (): Promise<any> => req('/api/field/worklist'),
  sync: (b: any): Promise<any> => crmPost('/api/field/sync', b),
  captures: (status?: string): Promise<any[]> => req(`/api/field/captures${crmQs({ status })}`),
  photoUrl: (id: string, n: number) => withToken(`${API_BASE}/api/field/captures/${encodeURIComponent(id)}/photos/${n}`),
  markFiled: (id: string): Promise<any> => crmPost(`/api/field/captures/${encodeURIComponent(id)}/filed`),
};
export const powerBi = {
  script: (): Promise<any> => req('/api/integration/reporting/powerbi.pq'),
};
/* ---- 13d: the state rules (ML-10 to ML-15) ---- */
export const stateRules = {
  current: (): Promise<any> => req('/api/config/state-rules'),
  states: (): Promise<any[]> => req('/api/config/state-rules/states'),
  forState: (state: string): Promise<any> => req(`/api/config/state-rules/${encodeURIComponent(state)}`),
  check: (state: string, area: string, b: any): Promise<any> => crmPost(`/api/config/state-rules/${encodeURIComponent(state)}/${encodeURIComponent(area)}/check`, b),
  clear: (state: string, area: string): Promise<any> => req(`/api/config/state-rules/${encodeURIComponent(state)}/${encodeURIComponent(area)}/check`, { method: 'DELETE' }),
};
/* ---- 13e: AI governance (ML-44) ---- */
export const aiGovernance = {
  register: (): Promise<any> => req('/api/ai/governance'),
  triageAccuracy: (days = 90): Promise<any> => req(`/api/ai/governance/triage-accuracy?days=${days}`),
  review: (feature: string, b: any): Promise<any> => crmPost(`/api/ai/governance/uses/${encodeURIComponent(feature)}/review`, b),
  residency: (b: any): Promise<any> => req('/api/ai/governance/residency', { method: 'PUT', body: JSON.stringify(b) }),
};

/* IT Service Management (build 41). The IT team's screens use /api/itsm; My
   Workspace's IT help uses /api/me/it, which only ever reads the signed-in
   person's own records. */
const itsmQs = (q: Record<string, any> = {}) => { const p = Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== ''); return p.length ? `?${p.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')}` : ''; };
export const itsmApi = {
  dashboard: (): Promise<any> => req('/api/itsm/dashboard'),
  lookups: (): Promise<any> => req('/api/itsm/lookups'),
  records: (q: Record<string, any> = {}): Promise<any[]> => req(`/api/itsm/records${itsmQs(q)}`),
  count: (q: Record<string, any> = {}): Promise<any> => req(`/api/itsm/records/count${itsmQs(q)}`),
  record: (id: string): Promise<any> => req(`/api/itsm/records/${id}`),
  create: (b: any): Promise<any> => crmPost('/api/itsm/records', b),
  update: (id: string, b: any): Promise<any> => crmPost(`/api/itsm/records/${id}`, b),
  assign: (id: string, b: any): Promise<any> => crmPost(`/api/itsm/records/${id}/assign`, b),
  status: (id: string, b: any): Promise<any> => crmPost(`/api/itsm/records/${id}/status`, b),
  reopen: (id: string, reason: string): Promise<any> => crmPost(`/api/itsm/records/${id}/reopen`, { reason }),
  link: (id: string, b: any): Promise<any> => crmPost(`/api/itsm/records/${id}/links`, b),
  unlink: (id: string, linkId: string, reason: string): Promise<any> => crmPost(`/api/itsm/records/${id}/links/${linkId}/remove`, { reason }),
  watch: (id: string, on: boolean): Promise<any> => crmPost(`/api/itsm/records/${id}/watch`, { on }),
  comment: (id: string, b: any): Promise<any> => crmPost(`/api/itsm/records/${id}/comments`, b),
  addTask: (id: string, b: any): Promise<any> => crmPost(`/api/itsm/records/${id}/tasks`, b),
  setTask: (id: string, taskId: string, b: any): Promise<any> => crmPost(`/api/itsm/records/${id}/tasks/${taskId}`, b),
  logTime: (id: string, b: any): Promise<any> => crmPost(`/api/itsm/records/${id}/time`, b),
  linkArticle: (id: string, b: any): Promise<any> => crmPost(`/api/itsm/records/${id}/knowledge`, b),
  reuse: (id: string, sourceId: string): Promise<any> => crmPost(`/api/itsm/records/${id}/reuse`, { sourceId }),
  suggest: (q: string): Promise<any[]> => req(`/api/itsm/knowledge/suggest${itsmQs({ q })}`),
  calendar: (from?: string, to?: string): Promise<any> => req(`/api/itsm/change-calendar${itsmQs({ from, to })}`),
  clashes: (id: string | null, start: string, end: string): Promise<any[]> => req(`/api/itsm/change-clashes${itsmQs({ id, start, end })}`),
  approvals: (): Promise<any[]> => req('/api/itsm/approvals/mine'),
  decide: (id: string, decision: string, note?: string): Promise<any> => crmPost(`/api/itsm/approvals/${id}`, { decision, note }),
  cis: (q: Record<string, any> = {}): Promise<any[]> => req(`/api/itsm/cmdb${itsmQs(q)}`),
  ci: (id: string): Promise<any> => req(`/api/itsm/cmdb/${id}`),
  saveCi: (b: any): Promise<any> => crmPost('/api/itsm/cmdb', b),
  ciStatus: (id: string, b: any): Promise<any> => crmPost(`/api/itsm/cmdb/${id}/status`, b),
  relate: (id: string, b: any): Promise<any> => crmPost(`/api/itsm/cmdb/${id}/relations`, b),
  unrelate: (id: string, relId: string): Promise<any> => crmPost(`/api/itsm/cmdb/${id}/relations/${relId}/remove`, {}),
  graph: (id: string, depth = 2): Promise<any> => req(`/api/itsm/cmdb/${id}/graph?depth=${depth}`),
  importCis: (b: any): Promise<any> => crmPost('/api/itsm/cmdb/import', b),
  fromFixedAsset: (b: any): Promise<any> => crmPost('/api/itsm/cmdb/from-fixed-asset', b),
  fixedAssets: (q?: string): Promise<any[]> => req(`/api/itsm/cmdb/fixed-assets${itsmQs({ q })}`),
  provisioning: (status?: string): Promise<any[]> => req(`/api/itsm/provisioning${itsmQs({ status })}`),
  retryProvision: (id: string): Promise<any> => crmPost(`/api/itsm/provisioning/${id}/retry`, {}),
  testProvisioning: (): Promise<any> => crmPost('/api/itsm/provisioning/test', {}),
  settings: (): Promise<any> => req('/api/itsm/settings'),
  saveSettings: (b: any): Promise<any> => crmPost('/api/itsm/settings', b),
  teams: (): Promise<any[]> => req('/api/itsm/teams'),
  team: (id: string): Promise<any> => req(`/api/itsm/teams/${id}`),
  saveTeam: (b: any): Promise<any> => crmPost('/api/itsm/teams', b),
  saveTeamMembers: (id: string, b: any): Promise<any> => crmPost(`/api/itsm/teams/${id}/members`, b),
  removeTeam: (id: string): Promise<any> => req(`/api/itsm/teams/${id}`, { method: 'DELETE' }),
  config: (kind: string): Promise<any[]> => req(`/api/itsm/config/${kind}`),
  saveConfig: (kind: string, b: any): Promise<any> => crmPost(`/api/itsm/config/${kind}`, b),
  removeConfig: (kind: string, id: string): Promise<any> => req(`/api/itsm/config/${kind}/${id}`, { method: 'DELETE' }),
  // My Workspace
  myCatalogue: (): Promise<any> => req('/api/me/it/catalogue'),
  myDevices: (): Promise<any[]> => req('/api/me/it/devices'),
  mySuggest: (q: string): Promise<any[]> => req(`/api/me/it/suggest${itsmQs({ q })}`),
  myRecords: (): Promise<any[]> => req('/api/me/it/records'),
  myRecord: (id: string): Promise<any> => req(`/api/me/it/records/${id}`),
  logIncident: (b: any): Promise<any> => crmPost('/api/me/it/incidents', b),
  order: (b: any): Promise<any> => crmPost('/api/me/it/orders', b),
  myComment: (id: string, body: string): Promise<any> => crmPost(`/api/me/it/records/${id}/comments`, { body }),
  myCancel: (id: string, reason: string): Promise<any> => crmPost(`/api/me/it/records/${id}/cancel`, { reason }),
  myApprovals: (): Promise<any[]> => req('/api/me/it/approvals'),
  myDecide: (id: string, decision: string, note?: string): Promise<any> => crmPost(`/api/me/it/approvals/${id}`, { decision, note }),
};
export const itsmFormApi = { itemForm: (itemId: string): Promise<any> => req(`/api/me/it/catalogue/${itemId}/form`) };

/* Community grants the council gives (build 42): staff screens under Community
   Engagement, and the assessor's own work in My Workspace. */
export const cgrantApi = {
  lookups: (): Promise<any> => req('/api/community-grants/lookups'),
  programs: (): Promise<any[]> => req('/api/community-grants/programs'),
  saveProgram: (b: any): Promise<any> => crmPost('/api/community-grants/programs', b),
  rounds: (q: Record<string, any> = {}): Promise<any[]> => req(`/api/community-grants/rounds${itsmQs(q)}`),
  round: (id: string): Promise<any> => req(`/api/community-grants/rounds/${id}`),
  saveRound: (b: any): Promise<any> => crmPost('/api/community-grants/rounds', b),
  roundAction: (id: string, action: string): Promise<any> => crmPost(`/api/community-grants/rounds/${id}/action`, { action }),
  panel: (id: string, members: any[]): Promise<any> => crmPost(`/api/community-grants/rounds/${id}/panel`, { members }),
  invites: (id: string, organisationIds: string[]): Promise<any> => crmPost(`/api/community-grants/rounds/${id}/invites`, { organisationIds }),
  moderation: (id: string): Promise<any> => req(`/api/community-grants/rounds/${id}/moderation`),
  approve: (id: string, b: any): Promise<any> => crmPost(`/api/community-grants/rounds/${id}/approve`, b),
  resolution: (id: string, b: any): Promise<any> => crmPost(`/api/community-grants/rounds/${id}/resolution`, b),
  budget: (id: string): Promise<any> => req(`/api/community-grants/rounds/${id}/budget`),
  organisations: (q?: string): Promise<any[]> => req(`/api/community-grants/organisations${itsmQs({ q })}`),
  applications: (q: Record<string, any> = {}): Promise<any[]> => req(`/api/community-grants/applications${itsmQs(q)}`),
  application: (id: string): Promise<any> => req(`/api/community-grants/applications/${id}`),
  scoreHistory: (id: string): Promise<any[]> => req(`/api/community-grants/applications/${id}/score-history`),
  eligibility: (id: string, b: any): Promise<any> => crmPost(`/api/community-grants/applications/${id}/eligibility`, b),
  assign: (b: any): Promise<any> => crmPost('/api/community-grants/applications/assign', b),
  moderate: (id: string, b: any): Promise<any> => crmPost(`/api/community-grants/applications/${id}/moderate`, b),
  recommend: (id: string, b: any): Promise<any> => crmPost(`/api/community-grants/applications/${id}/recommend`, b),
  awards: (q: Record<string, any> = {}): Promise<any[]> => req(`/api/community-grants/awards${itsmQs(q)}`),
  award: (id: string): Promise<any> => req(`/api/community-grants/awards/${id}`),
  agreementUrl: (id: string) => `/api/community-grants/awards/${id}/agreement`,
  terms: (id: string, b: any): Promise<any> => crmPost(`/api/community-grants/awards/${id}/terms`, b),
  issue: (id: string): Promise<any> => crmPost(`/api/community-grants/awards/${id}/issue`, {}),
  cancelAward: (id: string, reason: string): Promise<any> => crmPost(`/api/community-grants/awards/${id}/cancel`, { reason }),
  pay: (milestoneId: string): Promise<any> => crmPost(`/api/community-grants/milestones/${milestoneId}/pay`, {}),
  review: (reportId: string, b: any): Promise<any> => crmPost(`/api/community-grants/reports/${reportId}/review`, b),
  journalText: (roundId?: string): Promise<string> => reqText(`/api/community-grants/journal${itsmQs({ roundId })}`),
  agreementText: (id: string): Promise<string> => reqText(`/api/community-grants/awards/${id}/agreement`),
  // My Workspace
  mine: (): Promise<any[]> => req('/api/me/grant-assessments'),
  open: (id: string): Promise<any> => req(`/api/me/grant-assessments/${id}`),
  declare: (id: string, b: any): Promise<any> => crmPost(`/api/me/grant-assessments/${id}/declare`, b),
  score: (id: string, b: any): Promise<any> => crmPost(`/api/me/grant-assessments/${id}/scores`, b),
  documentBlob: (id: string, docId: string): Promise<Blob> => reqBlob(`/api/me/grant-assessments/${id}/documents/${docId}`),
};
/* A text or a file from the API with the signed-in headers (build 42). */
async function reqText(path: string): Promise<string> {
  const res = await fetch(`${API_BASE}${path}`, { headers: buildHeaders() });
  const t = await res.text();
  if (!res.ok) { let m = t; try { m = JSON.parse(t).message || t; } catch { /* plain text */ } throw new Error(String(m).slice(0, 300)); }
  return t;
}
async function reqBlob(path: string): Promise<Blob> {
  const res = await fetch(`${API_BASE}${path}`, { headers: buildHeaders() });
  if (!res.ok) { const t = await res.text(); let m = t; try { m = JSON.parse(t).message || t; } catch { /* plain text */ } throw new Error(String(m).slice(0, 300)); }
  return res.blob();
}

/* Build 43: fleet drivers and keys, sportsground seasons, internal rooms and libraries. */
export const bk43Api = {
  fleetSettings: (): Promise<any> => req('/api/fleet/settings'),
  saveFleetSettings: (b: any): Promise<any> => crmPost('/api/fleet/settings', b),
  testCabinet: (): Promise<any> => crmPost('/api/fleet/settings/test', {}),
  drivers: (): Promise<any[]> => req('/api/fleet/drivers'),
  fleetEmployees: (): Promise<any[]> => req('/api/fleet/employees'),
  saveDriver: (b: any): Promise<any> => crmPost('/api/fleet/drivers', b),
  fleetVehicles: (): Promise<any[]> => req('/api/fleet/vehicles'),
  saveFleetVehicle: (id: string, b: any): Promise<any> => crmPost(`/api/fleet/vehicles/${id}`, b),
  keyLog: (bookingId: string): Promise<any> => req(`/api/fleet/bookings/${bookingId}/keys`),
  manualKey: (bookingId: string, action: string): Promise<any> => crmPost(`/api/fleet/bookings/${bookingId}/keys`, { action }),
  poolBookings: (): Promise<any[]> => req('/api/pool-vehicles/bookings'),
  sgLookups: (): Promise<any> => req('/api/sportsgrounds/lookups'),
  seasons: (): Promise<any[]> => req('/api/sportsgrounds/seasons'),
  season: (id: string): Promise<any> => req(`/api/sportsgrounds/seasons/${id}`),
  saveSeason: (b: any): Promise<any> => crmPost('/api/sportsgrounds/seasons', b),
  seasonAction: (id: string, action: string): Promise<any> => crmPost(`/api/sportsgrounds/seasons/${id}/action`, { action }),
  sgApplications: (seasonId: string): Promise<any[]> => req(`/api/sportsgrounds/seasons/${seasonId}/applications`),
  sgApplication: (id: string): Promise<any> => req(`/api/sportsgrounds/applications/${id}`),
  sgDecline: (id: string, note: string): Promise<any> => crmPost(`/api/sportsgrounds/applications/${id}/decline`, { note }),
  grid: (seasonId: string): Promise<any> => req(`/api/sportsgrounds/seasons/${seasonId}/grid`),
  allocate: (seasonId: string, b: any): Promise<any> => crmPost(`/api/sportsgrounds/seasons/${seasonId}/allocations`, b),
  removeAllocation: (id: string): Promise<any> => crmPost(`/api/sportsgrounds/allocations/${id}/remove`, {}),
  issueSeason: (seasonId: string, allowClashes: boolean): Promise<any> => crmPost(`/api/sportsgrounds/seasons/${seasonId}/issue`, { allowClashes }),
  weatherClosures: (): Promise<any[]> => req('/api/sportsgrounds/weather-closures'),
  closeForWeather: (b: any): Promise<any> => crmPost('/api/sportsgrounds/weather-closures', b),
  conditions: (venueId?: string): Promise<any[]> => req(`/api/sportsgrounds/conditions${itsmQs({ venueId })}`),
  saveCondition: (b: any): Promise<any> => crmPost('/api/sportsgrounds/conditions', b),
  rooms: (): Promise<any[]> => req('/api/rooms'),
  saveRoom: (b: any): Promise<any> => crmPost('/api/rooms', b),
  panelToken: (id: string): Promise<any> => crmPost(`/api/rooms/${id}/panel-token`, {}),
  syncRoom: (id: string): Promise<any> => crmPost(`/api/rooms/${id}/sync`, {}),
  roomBookings: (q: Record<string, any> = {}): Promise<any[]> => req(`/api/rooms/bookings${itsmQs(q)}`),
  cancelRoomBooking: (id: string, reason: string): Promise<any> => crmPost(`/api/rooms/bookings/${id}/cancel`, { reason }),
  occupancy: (q: Record<string, any> = {}): Promise<any[]> => req(`/api/rooms/occupancy${itsmQs(q)}`),
  myRooms: (): Promise<any[]> => req('/api/me/rooms'),
  roomsAvailable: (q: Record<string, any>): Promise<any[]> => req(`/api/me/rooms/available${itsmQs(q)}`),
  bookRoom: (b: any): Promise<any> => crmPost('/api/me/rooms', b),
  cancelMyRoom: (id: string): Promise<any> => crmPost(`/api/me/rooms/${id}/cancel`, {}),
  checkInMyRoom: (id: string): Promise<any> => crmPost(`/api/me/rooms/${id}/check-in`, {}),
  librarySettings: (): Promise<any> => req('/api/libraries/settings'),
  saveLibrarySettings: (b: any): Promise<any> => crmPost('/api/libraries/settings', b),
  libraryCheck: (memberNumber: string): Promise<any> => crmPost('/api/libraries/check', { memberNumber }),
  libraryChecks: (): Promise<any[]> => req('/api/libraries/checks'),
  libraryVenues: (): Promise<any[]> => req('/api/libraries/venues'),
  setLibraryVenues: (venueIds: string[]): Promise<any[]> => crmPost('/api/libraries/venues', { venueIds }),
  libraryItems: (): Promise<any[]> => req('/api/libraries/items'),
  saveLibraryItem: (b: any): Promise<any> => crmPost('/api/libraries/items', b),
  libraryLoans: (q: Record<string, any> = {}): Promise<any[]> => req(`/api/libraries/loans${itsmQs(q)}`),
  requestLoan: (b: any): Promise<any> => crmPost('/api/libraries/loans', b),
  loanAction: (id: string, action: 'issue' | 'return' | 'cancel'): Promise<any> => crmPost(`/api/libraries/loans/${id}/${action}`, {}),
};

/* ---- Build 44: customer experience surveys and sub-brands (SRV-01, 02, 04, 06; MKT-06) ---- */
const qs44 = (q: any) => { const p = new URLSearchParams(); Object.entries(q || {}).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') p.set(k, String(v)); }); const s = p.toString(); return s ? `?${s}` : ''; };
export const svy44Api = {
  list: (q: any = {}): Promise<any[]> => req(`/api/surveys${qs44(q)}`),
  get: (id: string): Promise<any> => req(`/api/surveys/${id}`),
  save: (b: any): Promise<any> => crmPost('/api/surveys', b),
  saveStructure: (id: string, b: any): Promise<any> => crmPost(`/api/surveys/${id}/structure`, b),
  setStatus: (id: string, action: string): Promise<any> => crmPost(`/api/surveys/${id}/status`, { action }),
  copy: (id: string): Promise<any> => crmPost(`/api/surveys/${id}/copy`, {}),
  settings: (): Promise<any> => req('/api/surveys/settings'),
  saveSettings: (b: any): Promise<any> => crmPost('/api/surveys/settings', b),
  library: (): Promise<any[]> => req('/api/surveys/library'),
  saveLibrary: (b: any): Promise<any> => crmPost('/api/surveys/library', b),
  distribution: (id: string): Promise<any> => req(`/api/surveys/${id}/distribution`),
  qr: (id: string, format: 'png' | 'svg'): Promise<any> => req(`/api/surveys/${id}/qr?format=${format}`),
  invitations: (id: string): Promise<any[]> => req(`/api/surveys/${id}/invitations`),
  invite: (id: string, b: any): Promise<any> => crmPost(`/api/surveys/${id}/invite`, b),
  triggers: (id: string): Promise<any[]> => req(`/api/surveys/${id}/triggers`),
  saveTrigger: (id: string, b: any): Promise<any> => crmPost(`/api/surveys/${id}/triggers`, b),
  triggerChoices: (): Promise<any> => req('/api/surveys/trigger-choices'),
  runTriggers: (): Promise<any> => crmPost('/api/surveys/run-triggers', {}),
  sendReminders: (): Promise<any> => crmPost('/api/surveys/send-reminders', {}),
  dashboard: (id: string, q: any = {}): Promise<any> => req(`/api/surveys/${id}/dashboard${qs44(q)}`),
  across: (q: any = {}): Promise<any> => req(`/api/surveys/across${qs44(q)}`),
  responses: (id: string, q: any = {}): Promise<any> => req(`/api/surveys/${id}/responses${qs44(q)}`),
  response: (id: string, rid: string): Promise<any> => req(`/api/surveys/${id}/responses/${rid}`),
  file: (id: string, aid: string): Promise<any> => req(`/api/surveys/${id}/files/${aid}`),
  textAnswers: (id: string, qid: string, q: any = {}): Promise<any> => req(`/api/surveys/${id}/text/${qid}${qs44(q)}`),
  analyse: (id: string): Promise<any> => crmPost(`/api/surveys/${id}/analyse`, {}),
  exportResponses: (id: string, q: any): Promise<any> => req(`/api/surveys/${id}/export${qs44(q)}`),
  brands: (): Promise<any> => req('/api/sub-brands'),
  brandOptions: (): Promise<any> => req('/api/sub-brands/options'),
  brandStaff: (): Promise<any[]> => req('/api/sub-brands/staff'),
  saveBrand: (b: any): Promise<any> => crmPost('/api/sub-brands', b),
  saveBrandLogo: (id: string, b: any): Promise<any> => crmPost(`/api/sub-brands/${id}/logo`, b),
  saveBrandAdmins: (id: string, userIds: string[]): Promise<any> => crmPost(`/api/sub-brands/${id}/admins`, { userIds }),
  brandLogo: (id: string): Promise<Blob> => reqBlob(`/api/sub-brands/${id}/logo`),
};

// ---- Build 45 (FRM-05): electronic signatures --------------------------------
export const sign45Api = {
  list: (q: { status?: string; entity?: string; recordId?: string } = {}): Promise<any[]> => req(`/api/signing${crmQs(q)}`),
  settings: (): Promise<any> => req('/api/signing/settings'),
  saveSettings: (b: any): Promise<any> => crmPost('/api/signing/settings', b),
  detail: (id: string): Promise<any> => req(`/api/signing/${id}`),
  document: (id: string, which: 'original' | 'signed'): Promise<{ filename: string; contentType: string; contentBase64: string }> => req(`/api/signing/${id}/document${crmQs({ which })}`),
  verify: (id: string): Promise<{ valid: boolean; problems: string[]; documentHash: string; signedHash: string | null }> => req(`/api/signing/${id}/verify`),
  remind: (id: string): Promise<any> => crmPost(`/api/signing/${id}/remind`, {}),
  cancel: (id: string, reason: string): Promise<any> => crmPost(`/api/signing/${id}/cancel`, { reason }),
  poll: (): Promise<any> => crmPost('/api/signing/poll', {}),
  mine: (): Promise<any[]> => req('/api/me/signing'),
  myDetail: (id: string): Promise<any> => req(`/api/me/signing/${id}`),
  sign: (id: string, b: any): Promise<any> => crmPost(`/api/me/signing/${id}/sign`, b),
  decline: (id: string, reason: string): Promise<any> => crmPost(`/api/me/signing/${id}/decline`, { reason }),
};
// ---- Build 45 (MKT-02, MKT-04, MKT-05): mail-out approval, newsletters and deliverability
export const mkt45Api = {
  settings: (): Promise<any> => req('/api/community/marketing/settings'),
  saveSettings: (b: any): Promise<any> => crmPost('/api/community/marketing/settings', b),
  engagement: (): Promise<any> => req('/api/community/marketing/engagement'),
  suppressions: (): Promise<any[]> => req('/api/community/marketing/suppressions'),
  release: (address: string): Promise<any> => crmPost('/api/community/marketing/suppressions/release', { address }),
  checkDomain: (domain?: string): Promise<any> => crmPost('/api/community/marketing/check-domain', { domain }),
  readBounces: (): Promise<any> => crmPost('/api/community/marketing/read-bounces', {}),
  comments: (id: string): Promise<any[]> => req(`/api/community/marketing/campaigns/${id}/comments`),
  submit: (id: string, note?: string): Promise<any> => crmPost(`/api/community/marketing/campaigns/${id}/submit`, { note }),
  decide: (id: string, decision: 'approve' | 'return', comment?: string): Promise<any> => crmPost(`/api/community/marketing/campaigns/${id}/decide`, { decision, comment }),
  schedule: (id: string, at: string | null): Promise<any> => crmPost(`/api/community/marketing/campaigns/${id}/schedule`, { at }),
  saveBlocks: (id: string, blocks: any[]): Promise<any> => crmPost(`/api/community/marketing/campaigns/${id}/blocks`, { blocks }),
  uploadImage: (id: string, b: { contentType: string; dataBase64: string; alt?: string }): Promise<{ id: string }> => crmPost(`/api/community/marketing/campaigns/${id}/images`, b),
  preview: (id: string): Promise<{ subject: string; html: string }> => req(`/api/community/marketing/campaigns/${id}/preview`),
  test: (id: string, addresses: string[]): Promise<any> => crmPost(`/api/community/marketing/campaigns/${id}/test`, { addresses }),
  stats: (id: string): Promise<any> => req(`/api/community/marketing/campaigns/${id}/stats`),
};
/* ---- Build 46: structures, approvals, payroll paper, creditors, numbers, capital WIP ---- */
export const b46Api = {
  procSettings: (): Promise<any> => req('/api/procurement/settings'),
  poPdfUrl: (id: string, layout?: string): string => withToken(`${API_BASE}/api/procurement/orders/${id}/pdf${layout ? `?layout=${layout}` : ''}`),
  poEmail: (id: string, b: { to?: string; release?: boolean } = {}): Promise<any> => crmPost(`/api/procurement/orders/${id}/email`, b),
  poHold: (id: string, hold: boolean): Promise<any> => crmPost(`/api/procurement/orders/${id}/hold`, { hold }),
  poSendLog: (id: string): Promise<any[]> => req(`/api/procurement/orders/${id}/send-log`),
  poProgress: (id: string): Promise<any> => req(`/api/procurement/orders/${id}/progress`),
  poSendFailures: (): Promise<any[]> => req('/api/procurement/po-send-failures'),
  signReceipt: (id: string, b: { signedName: string; receiptKind?: string }): Promise<any> => crmPost(`/api/procurement/receipts/${id}/sign`, b),
  waitingOnReceipt: (): Promise<any[]> => req('/api/procurement/bills-waiting-on-receipt'),
  promptReceipt: (invoiceId: string): Promise<any> => crmPost(`/api/procurement/bills/${invoiceId}/prompt-receipt`, {}),
  billSignatures: (invoiceId: string): Promise<any> => req(`/api/procurement/bills/${invoiceId}/signatures`),
  captureQueue: (status?: string): Promise<any[]> => req(`/api/ap/capture-queue${status ? `?status=${status}` : ''}`),
  captureUpload: (files: Array<{ fileName: string; contentType: string; dataBase64: string }>): Promise<any> => crmPost('/api/ap/capture-queue', { files }),
  captureReadNew: (): Promise<any> => crmPost('/api/ap/capture-queue/read-new', {}),
  captureGet: (id: string): Promise<any> => req(`/api/ap/capture-queue/${id}`),
  captureFileUrl: (id: string): string => withToken(`${API_BASE}/api/ap/capture-queue/${id}/file`),
  captureClaim: (id: string): Promise<any> => crmPost(`/api/ap/capture-queue/${id}/claim`, {}),
  captureRelease: (id: string): Promise<any> => crmPost(`/api/ap/capture-queue/${id}/release`, {}),
  captureFinish: (id: string, b: { outcome: 'done' | 'rejected'; note?: string; invoiceId?: string }): Promise<any> => crmPost(`/api/ap/capture-queue/${id}/finish`, b),
  paperSettings: (): Promise<any> => req('/api/time/paper-settings'),
  savePaperSettings: (b: any): Promise<any> => crmPost('/api/time/paper-settings', b),
  printUrl: (employeeIds: string[], date: string, prefilled: boolean): string => withToken(`${API_BASE}/api/time/print?employeeIds=${employeeIds.join(',')}&date=${date}&prefilled=${prefilled ? '1' : '0'}`),
  scanUpload: (b: { fileName: string; dataBase64: string; employeeId?: string }): Promise<any> => crmPost('/api/time/scans', b),
  scans: (status?: string): Promise<any[]> => req(`/api/time/scans${status ? `?status=${status}` : ''}`),
  scan: (id: string): Promise<any> => req(`/api/time/scans/${id}`),
  scanImageUrl: (id: string): string => withToken(`${API_BASE}/api/time/scans/${id}/image`),
  fileScan: (id: string, b: any): Promise<any> => crmPost(`/api/time/scans/${id}/file`, b),
  numberFormats: (): Promise<any[]> => req('/api/rates/number-formats'),
  saveNumberFormat: (code: string, b: any): Promise<any[]> => crmPost(`/api/rates/number-formats/${code}`, b),
  checkNumber: (code: string, value: string): Promise<{ valid: boolean }> => req(`/api/rates/number-formats/${code}/check?value=${encodeURIComponent(value)}`),
  wipJobCosts: (): Promise<any[]> => req('/api/assets/wip/job-costs'),
  moveWipJobCosts: (b: { assetId?: string; date?: string } = {}): Promise<any> => crmPost('/api/assets/wip/job-costs', b),
  wipSetting: (): Promise<any> => req('/api/assets/wip/job-costs/setting'),
  saveWipSetting: (on: boolean): Promise<any> => crmPost('/api/assets/wip/job-costs/setting', { capitalToWip: on }),
  plantBasis: (id: string): Promise<any[]> => req(`/api/plant/${id}/basis-history`),
  addPlantBasis: (id: string, b: { basis: string; effectiveFrom: string; note?: string }): Promise<any[]> => crmPost(`/api/plant/${id}/basis-history`, b),
};
