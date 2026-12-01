/* =============================================================================
 * FCM — Firebase Cloud Messaging, HTTP v1, with an OAuth2 access token minted
 * from a service-account key. No dependencies.
 *
 * WHY HTTP v1 AND NOT THE SERVER KEY
 * -----------------------------------------------------------------------------
 * The legacy `https://fcm.googleapis.com/fcm/send` endpoint with a static
 * `Authorization: key=AAAA…` server key is deprecated and switched off. It was
 * also, for this product, the wrong shape twice over: a bearer credential with no
 * expiry, stored per council, that grants send-to-anyone on that project. HTTP v1
 * uses a short-lived access token derived from a service-account key, which is
 * the same pattern the mail integration already uses for Microsoft Graph.
 *
 * So there are two hops, and both are `node:crypto` and one HTTP POST each:
 *
 *   1. Sign an RS256 JWT with the service account's private key, asserting
 *      "I am <client_email> and I want the firebase.messaging scope", and POST
 *      it to the account's `token_uri` for an access token good for an hour.
 *   2. POST the message to
 *      `https://fcm.googleapis.com/v1/projects/<project>/messages:send`
 *      with that token.
 *
 * The access token is CACHED. Minting one per notification would triple the
 * outbound traffic of a broadcast and would be rate-limited by Google long
 * before the messages were.
 *
 * WHAT THIS FILE MAY KNOW
 * -----------------------------------------------------------------------------
 * The same as apns.ts: it is handed an already-sanitised `PushPayload` and can
 * express nothing else. See native-payload.ts for the rule and for why the
 * destination screen is deliberately not sent to Google.
 * ========================================================================== */
import { createPrivateKey, sign } from 'node:crypto';
import { b64url } from './web-push-crypto';
import { fetchWithTimeout } from '../common/http-client';
import { fcmMessage, type NativeSendOutcome, type PushPayload } from './native-payload';

export const FCM_DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
export const FCM_DEFAULT_BASE_URL = 'https://fcm.googleapis.com';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

/** Refresh a little before the hour is up: a token that expires between the
 *  check and the request is a 401 on a message that had nothing wrong with it. */
const TOKEN_SKEW_MS = 5 * 60 * 1000;

export type FcmConfig = {
  projectId: string;
  clientEmail: string;
  /** The `private_key` out of the service-account JSON: an RSA key in PEM form.
   *  Google's JSON escapes the newlines as `\n`; `normalisePem` undoes that. */
  privateKeyPem: string;
  /** The account's `token_uri`. Stored rather than hard-coded because that is
   *  the field Google would move. */
  tokenUri?: string;
};

/**
 * Undo the JSON escaping of a service-account key.
 *
 * The single most common way this is pasted wrong: somebody copies the
 * `private_key` value out of the JSON, which contains literal backslash-n rather
 * than newlines, and OpenSSL then refuses it with an error about the PEM header
 * that says nothing about the real cause.
 */
export function normalisePem(raw: string): string {
  return String(raw || '').replace(/\\r/g, '').replace(/\\n/g, '\n').trim();
}

/**
 * Sign one OAuth2 assertion.
 *
 * Exported so the suite can verify a real signature against the public half of a
 * key it generated, rather than trusting that a string with two dots is a JWT.
 * RS256 needs no DER-to-JOSE conversion — the signature is already the raw
 * modulus-width block — which is the one respect in which this is simpler than
 * the ES256 tokens next door.
 */
export function signFcmAssertion(opts: {
  clientEmail: string; privateKeyPem: string; tokenUri?: string; now?: number; ttlSeconds?: number;
}): string {
  const clientEmail = String(opts.clientEmail || '').trim();
  if (!clientEmail) throw new Error('The Google service-account address (client_email) is missing');
  let key;
  try {
    key = createPrivateKey({ key: normalisePem(opts.privateKeyPem), format: 'pem' });
  } catch (e: any) {
    throw new Error(`The Google service-account key could not be read: ${e?.message || e}. Paste the value of "private_key" from the downloaded JSON, including the BEGIN PRIVATE KEY line.`);
  }
  if (key.asymmetricKeyType !== 'rsa') {
    throw new Error(`The Google service-account key is a ${key.asymmetricKeyType || 'unknown'} key. A Firebase service account holds an RSA key; an elliptic-curve key here is usually the Apple .p8 pasted into the wrong box.`);
  }
  const nowSec = Math.floor((opts.now ?? Date.now()) / 1000);
  const aud = String(opts.tokenUri || FCM_DEFAULT_TOKEN_URI);
  const header = b64url(Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' }), 'utf8'));
  const claims = b64url(Buffer.from(JSON.stringify({
    iss: clientEmail,
    sub: clientEmail,
    scope: FCM_SCOPE,
    aud,
    iat: nowSec,
    exp: nowSec + Math.min(Math.max(60, opts.ttlSeconds ?? 3600), 3600),
  }), 'utf8'));
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`, 'utf8'), key);
  return `${header}.${claims}.${b64url(signature)}`;
}

/** One FCM client per council per process, holding the cached access token. */
export class FcmClient {
  private accessToken: string | null = null;
  private expiresAt = 0;

  constructor(
    private readonly cfg: FcmConfig,
    /** Test seam. Production passes nothing and Google's own address is used. */
    private readonly baseUrlOverride?: string,
  ) {}

  private get baseUrl(): string {
    return String(this.baseUrlOverride || FCM_DEFAULT_BASE_URL).replace(/\/+$/, '');
  }

  /** Drop the cached token — used after a 401, which is the one answer that says
   *  the token is the problem rather than the message. */
  forgetToken() { this.accessToken = null; this.expiresAt = 0; }

  /**
   * The access token, minted if the cached one is spent.
   *
   * Throws rather than returning null: a council whose service-account key does
   * not work has a configuration problem, and the caller turns that into a
   * `failed` outcome with the reason on the delivery row.
   */
  async token(timeoutMs = 10_000): Promise<string> {
    if (this.accessToken && Date.now() < this.expiresAt) return this.accessToken;
    const uri = String(this.cfg.tokenUri || FCM_DEFAULT_TOKEN_URI);
    const assertion = signFcmAssertion({
      clientEmail: this.cfg.clientEmail,
      privateKeyPem: this.cfg.privateKeyPem,
      tokenUri: uri,
    });
    const res = await fetchWithTimeout(uri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
      timeoutMs,
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      throw new Error(`Google would not issue an access token (${res.status}): ${text.slice(0, 200)}`);
    }
    let parsed: any = null;
    try { parsed = JSON.parse(text); } catch { /* handled below */ }
    const tok = String(parsed?.access_token || '');
    if (!tok) throw new Error('Google returned no access token');
    const life = Number(parsed?.expires_in || 3600) * 1000;
    this.accessToken = tok;
    this.expiresAt = Date.now() + Math.max(0, life - TOKEN_SKEW_MS);
    return tok;
  }

  /**
   * Send one notification to one registration token.
   *
   * Never throws, for the same reason apns.ts does not: the caller is
   * aggregating outcomes across a resident's devices.
   */
  async send(deviceToken: string, payload: PushPayload, opts: {
    ttlSeconds: number; timeoutMs?: number;
  }): Promise<NativeSendOutcome> {
    const url = `${this.baseUrl}/v1/projects/${encodeURIComponent(this.cfg.projectId)}/messages:send`;
    const body = JSON.stringify(fcmMessage(deviceToken, payload, opts.ttlSeconds));
    for (let attempt = 0; attempt < 2; attempt++) {
      let token: string;
      try {
        token = await this.token(opts.timeoutMs);
      } catch (e: any) {
        return { result: 'failed', detail: String(e?.message || e).slice(0, 300) };
      }
      let res: Response;
      try {
        res = await fetchWithTimeout(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body,
          timeoutMs: opts.timeoutMs ?? 10_000,
        });
      } catch (e: any) {
        return { result: 'retry', detail: `Could not reach Google: ${String(e?.message || e).slice(0, 200)}` };
      }
      const text = await res.text().catch(() => '');
      // A 401 means the token, not the message. Drop it and sign a new one once.
      if (res.status === 401 && attempt === 0) { this.forgetToken(); continue; }
      return interpretFcm(res.status, text, this.cfg.projectId);
    }
    return { result: 'retry', detail: 'Google rejected the access token twice' };
  }
}

/**
 * What Google's answer means.
 *
 * Pure and exported for the same reason as the APNs one: none of these can be
 * provoked against the real service on demand, so the suite feeds each in
 * directly. FCM puts the useful part in `error.details[].errorCode` rather than
 * in the status, and the status alone is not enough — a 400 is a dead token in
 * one case and a malformed payload in another.
 */
export function interpretFcm(status: number, rawBody: string, projectId: string): NativeSendOutcome {
  if (status >= 200 && status < 300) return { result: 'delivered' };

  let parsed: any = null;
  try { parsed = JSON.parse(rawBody || '{}'); } catch { /* a proxy's HTML error page */ }
  const err = parsed?.error || {};
  const statusName = String(err.status || '');
  const details: any[] = Array.isArray(err.details) ? err.details : [];
  const errorCode = String(details.map((d) => d?.errorCode).find(Boolean) || '');
  const message = String(err.message || '').slice(0, 200);

  // The app has been uninstalled, or the token was replaced long enough ago that
  // Google has forgotten it. Definitive.
  if (status === 404 || errorCode === 'UNREGISTERED' || statusName === 'NOT_FOUND') {
    return { result: 'gone', detail: 'The app is no longer installed on that device' };
  }
  // The token belongs to a DIFFERENT Firebase project. Not a dead device — a
  // council whose app was rebuilt against another project, or a credential
  // pasted from the wrong one. Deleting the registration would hide it.
  if (errorCode === 'SENDER_ID_MISMATCH' || statusName === 'PERMISSION_DENIED' || status === 403) {
    return {
      result: 'failed',
      detail: `Google says that device token does not belong to project ${projectId}. That is a configuration mismatch between the app build and this credential, not a device that has gone away.`,
    };
  }
  if (status === 429 || errorCode === 'QUOTA_EXCEEDED' || statusName === 'RESOURCE_EXHAUSTED') {
    return { result: 'retry', detail: 'Google is rate-limiting this project' };
  }
  if (status >= 500 || errorCode === 'UNAVAILABLE' || errorCode === 'INTERNAL' || statusName === 'UNAVAILABLE') {
    return { result: 'retry', detail: `Google returned ${status}${statusName ? ` (${statusName})` : ''}` };
  }
  if (status === 401) {
    return { result: 'failed', detail: 'Google rejected this council’s service-account credential. Check the service account has the Firebase Cloud Messaging API enabled.' };
  }
  return {
    result: 'failed',
    detail: `Google returned ${status}${statusName ? ` (${statusName})` : ''}${errorCode ? ` [${errorCode}]` : ''}${message ? `: ${message}` : ''}`.slice(0, 300),
  };
}
