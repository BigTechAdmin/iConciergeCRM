import { apiBase, COUNCIL_CODE } from '../config';
import { markSaved, NOT_A_SAVE } from '../util/unsavedGuard';
import { collapseInFlight, forgetSubmission, keyForSubmission, markCompleted, newIdemKey, signature } from './submission';
import { isOffline, noteApiResult } from '../util/connectivity';

/**
 * A tiny fetch wrapper for the LGERP resident portal API. It attaches the
 * council header and (when signed in) the resident's bearer token, and turns a
 * non-2xx response into a thrown ApiError carrying the server's message so the
 * screens can show something friendly.
 *
 * The token is injected by the auth layer via setAuthToken() so this module
 * stays free of storage concerns.
 */
export class ApiError extends Error {
  status: number;
  /**
   * The parsed body the server refused with, when there was one.
   *
   * A status and a sentence are enough for almost every refusal in this app,
   * and for one they are not: a 403 that means "re-enter your password before
   * doing this" has to be told apart from a 403 that means "not yours", because
   * the first one is answerable on the spot and the second is a dead end. The
   * server marks the answerable one with `stepUpRequired` and names the act, so
   * the screen can offer the prompt instead of showing a message that reads
   * like a wall. Nothing else reads this.
   */
  body: any;
  constructor(status: number, message: string, body: any = null) {
    super(message);
    this.status = status;
    this.body = body;
    this.name = 'ApiError';
  }
}

let authToken: string | null = null;
export function setAuthToken(token: string | null) {
  authToken = token;
}
export function getAuthToken() {
  return authToken;
}

/**
 * What the app does when the server says the session is no longer valid.
 *
 * A portal token expires, and staff can disable an account while somebody is
 * mid-task. Until this existed the app had no answer for a 401 at all: the
 * screen showed the server's message, the token stayed in memory AND in
 * storage, and every subsequent tap failed exactly the same way — the only way
 * out was to find My Account and sign out, which is not a thing anybody should
 * have to deduce. One expired session made the whole app look broken.
 *
 * The auth layer installs the real handler (see AuthContext): it forgets the
 * saved session and drops the app back to sign-in, which is what the staff web
 * app does on its side (apps/web/src/api.ts).
 */
let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

/**
 * Join an API path to the configured API base.
 *
 * The API and the resident app are served from DIFFERENT origins (the PWA has
 * its own static server), so a relative /api path resolves against the static
 * server — which has no /api route and, for an extensionless path, returns
 * index.html with a 200 rather than a 404. An <Image> then receives an HTML
 * document instead of image bytes and fails silently. Any path that came from
 * the API must go through here.
 */
export function apiUrl(path: string) {
  return `${apiBase()}${path}`;
}

/** Build an <Image source> for an authenticated portal image endpoint. React
 *  Native sends the council + bearer headers with the request, so protected
 *  attachment bytes load straight into an <Image> without inlining base64.
 *
 *  Nothing calls this today — and deliberately so. It works on iOS and Android
 *  and NOT on the web build, because a browser <img> cannot carry an
 *  Authorization header; every protected image in the app therefore goes
 *  through a short-lived signed path instead (see wasteBookingPhotoUri and
 *  friends in portal.ts). Kept because it is the correct native answer and the
 *  reason it is not used is worth having written down. */
/** A document the resident is entitled to, fetched with their session so it
 *  never needs a link that would work for anybody holding it (a rates notice
 *  PDF, M06 WP01.27). Returns the bytes as a Blob for the browser to open. */
export async function fetchDocument(path: string): Promise<{ blob: Blob; fileName: string }> {
  const headers: Record<string, string> = { 'X-Council-Code': COUNCIL_CODE };
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
  let res: Response;
  try { res = await fetch(`${apiBase()}${path}`, { headers }); }
  catch { throw new ApiError(0, isOffline() ? "You're offline. Reconnect and try again." : "Can't reach the council server just now."); }
  if (!res.ok) {
    let msg = `Something went wrong (${res.status}).`;
    try { const j = await res.json(); msg = j?.message || msg; } catch { /* not JSON */ }
    throw new ApiError(res.status, msg);
  }
  const cd = res.headers.get('content-disposition') || '';
  const m = cd.match(/filename="([^"]+)"/);
  return { blob: await res.blob(), fileName: m ? decodeURIComponent(m[1]) : 'document.pdf' };
}

export function authedImageSource(path: string) {
  const headers: Record<string, string> = { 'X-Council-Code': COUNCIL_CODE };
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
  return { uri: `${apiBase()}${path}`, headers };
}

/* ---- HOSTED CARD ENTRY (BR-14) -------------------------------------------
 * When the council's gateway takes the card on the bank's own page, a card
 * payment answers 409 HOSTED_CHECKOUT with the bank's page. Every pay screen's
 * call is finished here: the page is shown (components/HostedCheckout.tsx
 * registers how), then the same call is sent again with the payment's
 * reference, waiting while the bank finishes. The screen gets what it always
 * got: the receipt, or the bank's refusal. */
type HostedPlan = { reference: string; pageUrl: string; chargeAmount?: number; notice?: string };
let hostedUi: ((plan: HostedPlan) => Promise<string>) | null = null;
export function registerHostedCheckout(ui: ((plan: HostedPlan) => Promise<string>) | null) { hostedUi = ui; }
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  try { return await requestRaw<T>(method, path, body); } catch (e: any) {
    if (!(e instanceof ApiError) || e.status !== 409 || e.body?.code !== 'HOSTED_CHECKOUT' || !hostedUi) throw e;
    const reference = await hostedUi(e.body.checkout as HostedPlan);
    const next: any = { ...((body as any) || {}), hostedReference: reference };
    delete next.hosted;
    for (let i = 0; i < 45; i++) {
      try { return await requestRaw<T>(method, path, next); } catch (err: any) {
        if (err instanceof ApiError && err.status === 409 && err.body?.code === 'HOSTED_PENDING') { await new Promise((r) => setTimeout(r, 2000)); continue; }
        throw err;
      }
    }
    throw new ApiError(409, 'The bank has not finished with this payment yet. Please do not pay again. The council will see the result.');
  }
}
async function requestRaw<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isMutation = method !== 'GET' && method !== 'HEAD';
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (!isMutation) return send<T>(method, path, payload, '', '');

  // Per-SUBMISSION idempotency. This app previously sent no Idempotency-Key at
  // all, so a double tap — trivially easy on a phone, and likely when a slow
  // connection makes the first tap look ignored — created two service requests,
  // two bookings, two payments. `signature` identifies "the same write", an
  // identical write already in flight joins the first rather than starting a
  // second, and one moments after a completed write reuses its key so the server
  // returns the original result. See submission.ts.
  const sig = signature(method, path, payload ?? null);
  const idemKey = keyForSubmission(sig, newIdemKey);
  return collapseInFlight(sig, () => send<T>(method, path, payload, idemKey, sig));
}

async function send<T>(method: string, path: string, payload: string | undefined, idemKey: string, sig: string): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Council-Code': COUNCIL_CODE,
  };
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
  if (idemKey) headers['Idempotency-Key'] = idemKey;

  let res: Response;
  try {
    res = await fetch(`${apiBase()}${path}`, {
      method,
      headers,
      body: payload,
    });
  } catch (e: any) {
    // The fetch itself threw: no response at all. Tell the connectivity layer,
    // which is what puts the status strip on screen — once, quietly, instead of
    // every screen discovering the same outage separately.
    //
    // The MESSAGE has to be told apart too. "Check your connection and the API
    // address" is useless advice to somebody in a tunnel, and alarming advice to
    // somebody whose council server is simply still starting up. A definite
    // `navigator.onLine === false` is the one signal trustworthy enough to change
    // the wording on. See util/connectivity.ts.
    noteApiResult(false);
    throw new ApiError(
      0,
      isOffline()
        ? "You're offline. Reconnect and try again — anything you have typed is still here."
        : `Can't reach the council server. It may still be starting up.\n(${apiBase()})`
    );
  }
  // A response — any response, including a 404 or a 500 — proves the server is
  // reachable. Only transport failures count as unreachable.
  noteApiResult(true);

  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  // The session has gone (expired, or revoked by staff). Forget it here, once,
  // rather than letting every screen discover it separately. Sign-in and
  // registration are excluded on purpose: a 401 from those means "those
  // credentials are wrong", which the SignIn screen shows as an error — it is
  // not a session ending, and treating it as one would bounce the resident off
  // a screen they are already on.
  // `/portal/login/mfa` is in this list for the same reason as the other two,
  // and it is the one that would do real damage if it were left out: a resident
  // who mistypes the six digits is NOT holding a session that has expired — they
  // have no session at all yet. Treating that 401 as a session ending would wipe
  // the challenge they are part way through answering and bounce them back to a
  // blank sign-in screen, which looks exactly like the app having lost its mind.
  const AUTH_PATHS = ['/portal/login', '/portal/register', '/portal/login/mfa'];
  if (res.status === 401 && !AUTH_PATHS.some((p) => path.endsWith(p))) {
    setAuthToken(null);
    onUnauthorized();
  }

  if (!res.ok) {
    const msg =
      (data && (data.message || data.error)) ||
      (typeof data === 'string' && data) ||
      `Something went wrong (${res.status}).`;
    /* A REFUSED WRITE RELEASES ITS KEY. Nothing was created, so the replay
       window has nothing to protect, and holding it means the retry a resident
       makes after answering a step-up carries the same key and is handed the
       original refusal instead of being run. See api/submission.ts. */
    if (sig) forgetSubmission(sig);
    throw new ApiError(res.status, Array.isArray(msg) ? msg.join('\n') : String(msg), data);
  }
  if (idemKey) markCompleted(sig, idemKey);
  /* Build 34 (item 23): a successful write means what the resident typed has been sent. */
  if (method !== 'GET' && method !== 'HEAD' && !NOT_A_SAVE.test(path)) markSaved();
  return data as T;
}

export const http = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
};
