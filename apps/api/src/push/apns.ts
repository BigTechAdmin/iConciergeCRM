/* =============================================================================
 * APNs — Apple Push Notification service, over HTTP/2, with token-based
 * authentication (a `.p8` key and an ES256 JWT). No dependencies.
 *
 * WHY THIS IS HAND-WRITTEN, AGAIN
 * -----------------------------------------------------------------------------
 * Same argument as web-push-crypto.ts and vapid.ts, and it has not weakened:
 * LGERP is delivered as an offline zip onto a council's own machine, and every
 * package added here is one more thing to fetch, one more supply-chain surface
 * on a server holding a whole local government area's personal information, and
 * one more chance that the tested tree and the shipped tree differ. What APNs
 * actually needs is an HTTP/2 POST and an ES256 JWT. Node has `node:http2` and
 * `node:crypto`, and the JWS half is already written next door in vapid.ts —
 * `derToJose` in particular, which is the only genuinely fiddly part.
 *
 * THE FOUR THINGS APPLE WILL PUNISH YOU FOR, and where each is handled:
 *
 *   1. A NEW CONNECTION PER MESSAGE. APNs expects ONE long-lived HTTP/2 session
 *      carrying many multiplexed requests. Opening a TLS connection per
 *      notification is slow, and Apple treats it as abuse. `session()` below
 *      keeps one session per host and reuses it until it closes.
 *
 *   2. MINTING A TOKEN PER REQUEST. A provider token is valid for one hour, and
 *      Apple's documentation is explicit that a provider must NOT generate a new
 *      one more often than once every 20 minutes — do it anyway and the
 *      connection is refused with `TooManyProviderTokenUpdates`, which reads
 *      like a rate limit on messages and is not. `token()` caches, refreshes at
 *      50 minutes, and refuses to mint again inside 20 minutes even when asked.
 *
 *   3. THE WRONG HOST. `api.push.apple.com` and `api.sandbox.push.apple.com` are
 *      different services with different token namespaces. A production token
 *      sent to sandbox — or a TestFlight build's token sent to production — is
 *      rejected as `BadDeviceToken`, which is indistinguishable from a handset
 *      that has uninstalled the app. That is why this file NEVER reports
 *      BadDeviceToken as `gone`: deleting a resident's registration because
 *      somebody ticked the wrong environment is a silent, permanent loss.
 *
 *   4. THE WRONG TOPIC. `apns-topic` must be the app's bundle identifier. A
 *      mismatch is a 400 `TopicDisallowed`/`DeviceTokenNotForTopic`, again in the
 *      family of errors that look like a bad token and are not.
 *
 * WHAT THIS FILE MAY AND MAY NOT KNOW
 * -----------------------------------------------------------------------------
 * It is handed a payload object that has ALREADY been through
 * `lockScreenPayload`. It reads five fields off it and can express nothing else.
 * See native-payload.ts, which is the only place a notice becomes an Apple
 * `aps` dictionary, and which exists precisely so that "the API allows it" can
 * never become a reason the body of somebody's rates notice renders on a lock
 * screen in a waiting room.
 * ========================================================================== */
import { connect, constants, type ClientHttp2Session } from 'node:http2';
import { createPrivateKey, sign } from 'node:crypto';
import { b64url } from './web-push-crypto';
import { derToJose } from './vapid';
import type { NativeSendOutcome, PushPayload } from './native-payload';
import { apnsBody } from './native-payload';

/** Apple's two hosts. Different services, different token namespaces. */
export const APNS_HOST_PRODUCTION = 'https://api.push.apple.com';
export const APNS_HOST_SANDBOX = 'https://api.sandbox.push.apple.com';

/** A provider token is good for an hour. Refresh well inside that… */
const TOKEN_REFRESH_MS = 50 * 60 * 1000;
/** …but never more often than Apple's stated floor, whatever asks for it. */
const TOKEN_MIN_INTERVAL_MS = 20 * 60 * 1000;

export type ApnsConfig = {
  /** The `.p8` key's id, from the Apple Developer portal. Becomes the JWT `kid`. */
  keyId: string;
  /** The 10-character Apple team id. Becomes the JWT `iss`. */
  teamId: string;
  /** The app's bundle identifier. Sent as `apns-topic`. */
  topic: string;
  /** The contents of the `.p8` file: a PKCS#8 PEM holding a P-256 private key. */
  privateKeyPem: string;
  /** Which of Apple's two services this council's tokens belong to. */
  environment: 'sandbox' | 'production';
};

/**
 * Sign one APNs provider token.
 *
 * The whole format: `{"alg":"ES256","kid":<key id>}` . `{"iss":<team>,"iat":<now>}`
 * . ES256 signature, base64url, dots between. There is no `exp` — Apple derives
 * the one-hour life from `iat`, and supplying an `exp` is a 403.
 *
 * Exported so the test suite can verify a token this code produced with
 * `crypto.verify` against the public half of a key it generated, rather than
 * trusting that a string with two dots in it is a JWT.
 */
export function signApnsToken(opts: {
  keyId: string; teamId: string; privateKeyPem: string; now?: number;
}): string {
  const keyId = String(opts.keyId || '').trim();
  const teamId = String(opts.teamId || '').trim();
  if (!keyId) throw new Error('The Apple push key id (kid) is missing');
  if (!teamId) throw new Error('The Apple team id is missing');
  // `createPrivateKey` accepts the .p8 PEM as Apple hands it over, unchanged —
  // including the "BEGIN PRIVATE KEY" header. A key pasted with Windows line
  // endings or a trailing blank line still parses; one pasted with the header
  // stripped does not, which is the usual support call, so it is named.
  let key;
  try {
    key = createPrivateKey({ key: opts.privateKeyPem, format: 'pem' });
  } catch (e: any) {
    throw new Error(`The Apple push key (.p8) could not be read: ${e?.message || e}. Paste the whole file, including the BEGIN PRIVATE KEY line.`);
  }
  if (key.asymmetricKeyType !== 'ec') {
    throw new Error(`The Apple push key is a ${key.asymmetricKeyType || 'unknown'} key. A .p8 downloaded from the Apple Developer portal is an elliptic-curve key; an RSA key here is usually the Google service account pasted into the wrong box.`);
  }
  const header = b64url(Buffer.from(JSON.stringify({ alg: 'ES256', kid: keyId }), 'utf8'));
  const payload = b64url(Buffer.from(JSON.stringify({
    iss: teamId,
    iat: Math.floor((opts.now ?? Date.now()) / 1000),
  }), 'utf8'));
  // DER out of Node, converted to the JWS raw R||S form. Exactly the trap
  // vapid.ts documents: hand the DER bytes to base64url and every request comes
  // back 403 with no explanation.
  const der = sign('sha256', Buffer.from(`${header}.${payload}`, 'utf8'), { key, dsaEncoding: 'der' });
  return `${header}.${payload}.${b64url(derToJose(der))}`;
}

/**
 * One APNs client per council per process.
 *
 * Holds the two things that must not be per-message: the HTTP/2 session and the
 * provider token.
 */
export class ApnsClient {
  private cachedToken: string | null = null;
  private cachedAt = 0;
  /**
   * ONE SESSION PER HOST, not one session.
   *
   * Apple's sandbox and production services are different hosts, and a council
   * running a TestFlight pilot alongside a live app legitimately holds tokens for
   * both at once — the device row records which, and the send says so. A single
   * session that closed and reopened whenever the environment changed would make
   * an alternating list of devices open a connection per message, which is the
   * thing Apple penalises and the thing this cache exists to prevent. Two
   * long-lived sessions cost nothing; in the ordinary case, where every token is
   * production, only one is ever opened.
   */
  private readonly sessions = new Map<string, ClientHttp2Session>();

  constructor(
    private readonly cfg: ApnsConfig,
    /** Test seam. Production passes nothing and the environment picks the host. */
    private readonly hostOverride?: string,
  ) {}

  /**
   * Which of Apple's two services a given token belongs to.
   *
   * The DEVICE's own environment wins over the council's default, because it is
   * the more specific fact: the council setting says what a normal build
   * produces, and the device row says what THIS installation was actually issued
   * with. Getting this wrong is not a visible error — it is `BadDeviceToken`,
   * which reads exactly like a handset that has uninstalled the app.
   */
  private hostFor(environment?: 'sandbox' | 'production'): string {
    if (this.hostOverride) return this.hostOverride;
    const env = environment || this.cfg.environment;
    return env === 'sandbox' ? APNS_HOST_SANDBOX : APNS_HOST_PRODUCTION;
  }

  /**
   * The current provider token, minted if it is old enough to be worth
   * replacing.
   *
   * `force` exists for exactly one caller: a 403 `ExpiredProviderToken`, which is
   * what a server whose clock has drifted gets. Even then the 20-minute floor is
   * honoured, because hammering Apple with new tokens is how a provider gets its
   * connection closed rather than its problem fixed.
   */
  token(force = false, now = Date.now()): string {
    const age = now - this.cachedAt;
    const stale = !this.cachedToken || age > TOKEN_REFRESH_MS;
    const allowed = age > TOKEN_MIN_INTERVAL_MS;
    if (this.cachedToken && !(stale && allowed) && !(force && allowed)) return this.cachedToken;
    this.cachedToken = signApnsToken({ keyId: this.cfg.keyId, teamId: this.cfg.teamId, privateKeyPem: this.cfg.privateKeyPem, now });
    this.cachedAt = now;
    return this.cachedToken;
  }

  /** The long-lived HTTP/2 session for one host, opened once and reused. */
  private session(host: string): ClientHttp2Session {
    const live = this.sessions.get(host);
    if (live && !live.closed && !live.destroyed) return live;
    const s = connect(host);
    // Without a handler an asynchronous session error is an unhandled 'error'
    // event, which in Node terminates the process. A council's API must not exit
    // because Apple dropped a connection.
    const forget = () => { if (this.sessions.get(host) === s) this.sessions.delete(host); };
    s.on('error', forget);
    s.on('close', forget);
    s.on('goaway', forget);
    this.sessions.set(host, s);
    return s;
  }

  /** Let a process exit, and let a test tear down. */
  close() {
    for (const s of this.sessions.values()) { try { s.close(); } catch { /* already gone */ } }
    this.sessions.clear();
  }

  /**
   * Send one notification to one device token.
   *
   * Never throws. Everything — a refused connection, a malformed key, Apple
   * having a bad ten minutes — comes back as an outcome the caller records
   * against the delivery row, because a throw here would lose the results for
   * the resident's other devices.
   */
  async send(deviceToken: string, payload: PushPayload, opts: {
    ttlSeconds: number; timeoutMs?: number; environment?: 'sandbox' | 'production';
  }): Promise<NativeSendOutcome> {
    const body = Buffer.from(JSON.stringify(apnsBody(payload)), 'utf8');
    // Apple's ceiling for an alert push is 4 KB. Ours is a category name and a
    // fixed sentence, so this cannot fire — which is exactly why it is checked
    // rather than assumed: a payload over the limit is a 413 that reads like an
    // authentication failure.
    if (body.length > 4096) {
      return { result: 'failed', detail: `The notification is ${body.length} bytes; Apple's limit is 4096.` };
    }
    let first = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.once(deviceToken, body, opts, !first);
      first = false;
      // A stale provider token is the one error worth retrying immediately: the
      // fix is entirely ours and takes a signature.
      if (res.retryWithNewToken && attempt === 0) continue;
      return res;
    }
    return { result: 'retry', detail: 'Apple rejected the provider token twice' };
  }

  private once(deviceToken: string, body: Buffer, opts: {
    ttlSeconds: number; timeoutMs?: number; environment?: 'sandbox' | 'production';
  }, forceToken: boolean): Promise<NativeSendOutcome & { retryWithNewToken?: boolean }> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (r: NativeSendOutcome & { retryWithNewToken?: boolean }) => {
        if (done) return; done = true; resolve(r);
      };
      const environment = opts.environment || this.cfg.environment;
      let s: ClientHttp2Session;
      try { s = this.session(this.hostFor(opts.environment)); } catch (e: any) {
        return finish({ result: 'retry', detail: `Could not open a connection to Apple: ${String(e?.message || e).slice(0, 200)}` });
      }
      let jwt: string;
      try { jwt = this.token(forceToken); } catch (e: any) {
        // A key that cannot be read will not become readable on the next attempt.
        return finish({ result: 'failed', detail: String(e?.message || e).slice(0, 300) });
      }

      let req;
      try {
        req = s.request({
          [constants.HTTP2_HEADER_METHOD]: 'POST',
          [constants.HTTP2_HEADER_PATH]: `/3/device/${encodeURIComponent(deviceToken)}`,
          [constants.HTTP2_HEADER_AUTHORIZATION]: `bearer ${jwt}`,
          'apns-topic': this.cfg.topic,
          // 'alert', never 'background'. A background push is a silent one, and a
          // council has no business waking a resident's phone without telling
          // them why — the same reasoning as `userVisibleOnly: true` on the web.
          'apns-push-type': 'alert',
          // 5, not 10. These are council notices, not calls. 10 asks the phone to
          // wake from low power; spending that on a road closure is how a sender
          // gets throttled.
          'apns-priority': '5',
          // When Apple should stop trying. 0 would mean "attempt once and
          // discard", which loses the notice for a phone that is simply off.
          'apns-expiration': String(Math.floor(Date.now() / 1000) + Math.max(0, opts.ttlSeconds)),
          // The same collapse key the web payload uses, so a second notice about
          // one message replaces the first rather than stacking.
          'apns-collapse-id': String(payloadTag(body)).slice(0, 64),
          [constants.HTTP2_HEADER_CONTENT_LENGTH]: body.length,
        });
      } catch (e: any) {
        return finish({ result: 'retry', detail: `Could not start a request to Apple: ${String(e?.message || e).slice(0, 200)}` });
      }

      req.setTimeout(Math.max(1_000, opts.timeoutMs ?? 10_000), () => {
        try { req.close(constants.NGHTTP2_CANCEL); } catch { /* already closing */ }
        finish({ result: 'retry', detail: 'Apple did not answer in time' });
      });

      let status = 0;
      const chunks: Buffer[] = [];
      req.on('response', (headers) => { status = Number(headers[constants.HTTP2_HEADER_STATUS] || 0); });
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('error', (e: any) => finish({ result: 'retry', detail: `Could not reach Apple: ${String(e?.message || e).slice(0, 200)}` }));
      // The EFFECTIVE environment, so a BadDeviceToken names the service the
      // token was actually tried against rather than the council's default.
      req.on('end', () => finish(interpret(status, Buffer.concat(chunks).toString('utf8'), { environment, topic: this.cfg.topic })));
      req.end(body);
    });
  }
}

/** The collapse id, read back off the body we just serialised so that there is
 *  one source for it rather than two that can disagree. */
function payloadTag(body: Buffer): string {
  try { return String(JSON.parse(body.toString('utf8'))?.['lgerp-tag'] || ''); } catch { return ''; }
}

/**
 * What Apple's answer means.
 *
 * Exported and pure, because this is the part that cannot be tested against the
 * real service and is the part most likely to be wrong: every one of these
 * status/reason pairs is documented by Apple and none of them can be provoked on
 * demand. The suite feeds each one in directly.
 *
 * The distinction that matters most is which of these DELETES a resident's
 * registration. Only 410 does. `BadDeviceToken` is a 400 and is left alone,
 * because it is what a correct token looks like when it is sent to the wrong one
 * of Apple's two hosts — and deleting on it would mean a single wrong tick box
 * quietly unregistering an entire council's iPhones.
 */
export function interpret(status: number, rawBody: string, cfg: Pick<ApnsConfig, 'environment' | 'topic'>): NativeSendOutcome & { retryWithNewToken?: boolean } {
  let reason = '';
  try { reason = String(JSON.parse(rawBody || '{}')?.reason || ''); } catch { reason = ''; }

  if (status >= 200 && status < 300) return { result: 'delivered' };

  // The one definitive answer: the app is no longer on this device. Apple says
  // so precisely, and no amount of retrying changes it.
  if (status === 410 || reason === 'Unregistered') {
    return { result: 'gone', detail: 'The app is no longer installed on that device' };
  }

  if (status === 403 || reason === 'ExpiredProviderToken' || reason === 'InvalidProviderToken' || reason === 'MissingProviderToken') {
    if (reason === 'ExpiredProviderToken') {
      // Our clock, or a token we held slightly too long. One fresh signature and
      // a second attempt; if that fails too it is a real configuration problem.
      return { result: 'retry', detail: 'Apple said the provider token had expired', retryWithNewToken: true };
    }
    return {
      result: 'failed',
      detail: `Apple rejected this council's push key (${reason || status}). Check the key id, the team id and that the .p8 belongs to this Apple team.`,
    };
  }

  if (reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic') {
    // NOT 'gone'. See the header, and the comment above.
    return {
      result: 'failed',
      detail: `Apple would not accept that device token against ${cfg.topic} on the ${cfg.environment} service. This is what a valid token looks like when it is sent to the wrong one of Apple's two services, or against the wrong bundle identifier — check the environment before assuming the device is gone.`,
    };
  }
  if (reason === 'TopicDisallowed') {
    return { result: 'failed', detail: `Apple will not accept "${cfg.topic}" as the topic for this key. It must be the app's bundle identifier.` };
  }
  if (reason === 'PayloadTooLarge') {
    return { result: 'failed', detail: 'The notification was larger than Apple allows' };
  }

  // 429 and 5xx are Apple's problem and will pass. So is a 503 with no body.
  if (status === 429 || status >= 500 || reason === 'TooManyRequests' || reason === 'TooManyProviderTokenUpdates' || reason === 'ServiceUnavailable' || reason === 'InternalServerError') {
    return { result: 'retry', detail: `Apple returned ${status}${reason ? ` (${reason})` : ''}` };
  }

  return { result: 'failed', detail: `Apple returned ${status}${reason ? ` (${reason})` : ''}`.slice(0, 300) };
}
