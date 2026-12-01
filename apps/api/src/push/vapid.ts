/* =============================================================================
 * VAPID — Voluntary Application Server Identification, RFC 8292.
 *
 * WHAT IT IS FOR
 * -----------------------------------------------------------------------------
 * A push endpoint is an unauthenticated URL: anybody who has it can POST to it
 * and make somebody's phone buzz. VAPID is how the application server says "this
 * is me" — every push request carries a short-lived ES256 JWT signed by a
 * keypair whose PUBLIC half the browser was given at subscribe time. The push
 * service checks the signature against that key, so a leaked endpoint alone is
 * not enough to send anything: an attacker would also have to hold the council's
 * private key.
 *
 * That is also why the keypair must be STABLE, and why this file exists at all
 * rather than a call to `web-push`. A `PushSubscription` is bound to the
 * `applicationServerKey` it was created with. Change the keypair and every
 * subscription made under the old one is permanently dead — every push request
 * for them returns 403, no resident is told anything, and the only symptom is
 * silence. It is the single worst failure mode in this feature, so where the key
 * lives is a product decision and not an implementation detail; see
 * push.service.ts, which stores it in the council's own database.
 *
 * NO `jsonwebtoken`, NO `jose`
 * -----------------------------------------------------------------------------
 * A JWS is three base64url segments joined by dots. Two of them are JSON. The
 * third is an ECDSA signature. That is the whole format, and it is written out
 * below rather than pulled in as two more packages a council has to download.
 *
 * THE ONE TRAP
 * -----------------------------------------------------------------------------
 * `crypto.sign` returns a DER-encoded ECDSA signature — an ASN.1 SEQUENCE of two
 * INTEGERs, variable length, each with a leading zero byte whenever its high bit
 * is set. JWS ES256 wants the P1363 / "raw" form: R and S as fixed 32-byte
 * big-endian values, concatenated, always exactly 64 bytes. Handing the DER
 * bytes straight to base64url produces a signature that verifies nowhere, and
 * the push service's answer to it is a bare 401 with no explanation. The
 * conversion is `derToJose` below, and `db/notificationtest.js` verifies a real
 * signed token with `crypto.verify` rather than trusting that it looks right.
 * ========================================================================== */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { b64url, unb64url } from './web-push-crypto';

/** A P-256 coordinate, and therefore R, S and the private scalar, are 32 bytes. */
const P256_COORD_LEN = 32;

export type VapidKeys = {
  /** base64url of the uncompressed public point (0x04 || X || Y) — 65 bytes.
   *  This exact string is what the browser passes as `applicationServerKey`. */
  publicKey: string;
  /** base64url of the private scalar `d` — 32 bytes. */
  privateKey: string;
};

/**
 * Generate a fresh VAPID keypair.
 *
 * Exported as JWK coordinates rather than PEM because that is the form both ends
 * of this file need: the public key has to become the 65-byte uncompressed point
 * a browser wants, and the private key has to be re-imported later without
 * carrying an encoding decision around with it.
 */
export function generateVapidKeys(): VapidKeys {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const priv = privateKey.export({ format: 'jwk' }) as { d: string };
  const x = padCoord(unb64url(pub.x));
  const y = padCoord(unb64url(pub.y));
  return {
    publicKey: b64url(Buffer.concat([Buffer.from([0x04]), x, y])),
    privateKey: b64url(padCoord(unb64url(priv.d))),
  };
}

/**
 * Left-pad a coordinate to 32 bytes.
 *
 * JWK coordinates are supposed to be fixed-width already, but a scalar whose top
 * byte happens to be zero can come back one byte short from some encoders. A
 * 64-byte public point built from a 31-byte X is silently wrong: it parses, it
 * base64s, and every push it signs is rejected.
 */
function padCoord(b: Buffer): Buffer {
  if (b.length === P256_COORD_LEN) return b;
  if (b.length > P256_COORD_LEN) return b.subarray(b.length - P256_COORD_LEN);
  return Buffer.concat([Buffer.alloc(P256_COORD_LEN - b.length), b]);
}

/** The JWK form of a stored public key — used to sign, and by the tests to verify. */
export function publicKeyJwk(publicKey: string) {
  const raw = unb64url(publicKey);
  if (raw.length !== 65 || raw[0] !== 0x04) throw new Error('VAPID public key is not a 65-byte uncompressed P-256 point');
  return {
    kty: 'EC' as const, crv: 'P-256' as const,
    x: b64url(raw.subarray(1, 33)),
    y: b64url(raw.subarray(33, 65)),
  };
}

/** Import the stored keypair as a signing key. The public half is required:
 *  a JWK private key carries x and y as well, and Node will not accept `d` alone. */
export function privateKeyObject(keys: VapidKeys): KeyObject {
  const jwk = publicKeyJwk(keys.publicKey);
  return createPrivateKey({ key: { ...jwk, d: keys.privateKey }, format: 'jwk' });
}

/** The verification key, for callers that want to check a token they just made. */
export function publicKeyObject(publicKey: string): KeyObject {
  return createPublicKey({ key: publicKeyJwk(publicKey), format: 'jwk' });
}

/**
 * Convert a DER ECDSA signature to the JWS "raw" R||S form.
 *
 * DER: 0x30 <len> 0x02 <rlen> <r bytes> 0x02 <slen> <s bytes>. Each INTEGER is
 * minimally encoded and signed, so it gains a leading 0x00 whenever its first
 * byte would otherwise look negative, and loses leading bytes when it is small.
 * JWS wants both values as exactly 32 bytes, big-endian, unpadded of sign bytes.
 *
 * Written as a parser rather than fixed offsets because those lengths genuinely
 * vary between signatures of the same key — roughly one signature in 256 has a
 * short R or S, so an offset-based version passes every test you write on
 * Tuesday and fails in production on Thursday.
 */
export function derToJose(der: Buffer): Buffer {
  let i = 0;
  if (der[i++] !== 0x30) throw new Error('ECDSA signature is not a DER SEQUENCE');
  // Length: short form, or long form with a one-byte length (a P-256 signature
  // is ~70 bytes, so more than one length byte cannot occur).
  if (der[i] === 0x81) i += 2; else i += 1;

  const readInt = (): Buffer => {
    if (der[i++] !== 0x02) throw new Error('ECDSA signature component is not a DER INTEGER');
    const len = der[i++];
    let v = der.subarray(i, i + len);
    i += len;
    // Drop the sign byte DER adds, then left-pad back to the fixed width.
    while (v.length > P256_COORD_LEN && v[0] === 0x00) v = v.subarray(1);
    return padCoord(v);
  };

  const r = readInt();
  const s = readInt();
  return Buffer.concat([r, s]);
}

/**
 * The audience of a VAPID token is the push service's ORIGIN — scheme, host and
 * port, and nothing else. Sending the full endpoint (which contains the
 * subscription's secret path) as the `aud` claim would both fail validation and
 * write a bearer capability into a token that travels further than it needs to.
 */
export function audienceFor(endpoint: string): string {
  const u = new URL(endpoint);
  return `${u.protocol}//${u.host}`;
}

/**
 * How long a token is good for.
 *
 * RFC 8292 §2 caps `exp` at 24 hours from now and push services enforce it. We
 * use 12, which is comfortably inside the cap on a server whose clock may be a
 * little out — a council PC that has drifted forward by an hour would have every
 * 24-hour token rejected as already expired, and the error tells you nothing.
 * Tokens are minted per request and never stored, so a shorter life costs
 * nothing but a signature.
 */
export const VAPID_TOKEN_TTL_SECONDS = 12 * 60 * 60;

/**
 * Sign one VAPID JWT.
 *
 * `subject` must be a `mailto:` or `https:` URL — it is the contact a push
 * service uses when a sender is misbehaving, and services do reject tokens whose
 * `sub` is neither. It is checked here rather than left to a 400 from Google
 * with a message nobody reads.
 */
export function signVapidJwt(opts: {
  keys: VapidKeys;
  audience: string;
  subject: string;
  /** Overridable so tests can assert the bound; production always uses the default. */
  ttlSeconds?: number;
  /** Injectable clock, again for the tests — an `exp` assertion needs a fixed now. */
  now?: number;
}): string {
  const subject = String(opts.subject || '').trim();
  if (!/^(mailto:|https:\/\/)/i.test(subject)) {
    throw new Error('VAPID subject must be a mailto: address or an https:// URL');
  }
  const nowSec = Math.floor((opts.now ?? Date.now()) / 1000);
  const ttl = Math.min(Math.max(1, opts.ttlSeconds ?? VAPID_TOKEN_TTL_SECONDS), 24 * 60 * 60);

  const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8'));
  const payload = b64url(Buffer.from(JSON.stringify({
    aud: opts.audience,
    exp: nowSec + ttl,
    sub: subject,
  }), 'utf8'));
  const signingInput = Buffer.from(`${header}.${payload}`, 'utf8');

  // `dsaEncoding: 'der'` is stated explicitly rather than left to the default.
  // Node can also emit the raw form directly ('ieee-p1363'), and relying on
  // whichever a given Node build defaults to is how this breaks on a council's
  // machine and not on ours. We ask for DER and convert, so the format is our
  // decision and `derToJose` is exercised on every single push.
  const der = sign('sha256', signingInput, { key: privateKeyObject(opts.keys), dsaEncoding: 'der' });
  return `${header}.${payload}.${b64url(derToJose(der))}`;
}

/**
 * The `Authorization` header for a push request, in the VAPID scheme (RFC 8292
 * §3.1): the token and the public key travel together, because the push service
 * has to check the signature against the same key the browser recorded.
 */
export function vapidAuthorizationHeader(opts: {
  keys: VapidKeys;
  endpoint: string;
  subject: string;
  ttlSeconds?: number;
  now?: number;
}): string {
  const jwt = signVapidJwt({
    keys: opts.keys,
    audience: audienceFor(opts.endpoint),
    subject: opts.subject,
    ttlSeconds: opts.ttlSeconds,
    now: opts.now,
  });
  return `vapid t=${jwt}, k=${opts.keys.publicKey}`;
}
