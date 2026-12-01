/* =============================================================================
 * Web Push message encryption — RFC 8291 (`aes128gcm`), implemented here.
 *
 * WHY THIS IS HAND-WRITTEN RATHER THAN `npm i web-push`
 * -----------------------------------------------------------------------------
 * LGERP is delivered as an offline zip that installs against a council's own
 * machine, and `setup-windows.ps1` already has to be talked out of needing the
 * internet. Every dependency added here is another package a council must fetch,
 * another supply-chain surface on a machine holding a whole LGA's personal
 * information, and another thing that can be a different version on the tested
 * tree and the shipped one. Everything below is `node:crypto` — HMAC-SHA256,
 * ECDH on P-256, and AES-128-GCM, all of which Node has had for a decade.
 *
 * THE ACCEPTANCE CRITERION
 * -----------------------------------------------------------------------------
 * There is no way to tell "this encrypted correctly" from "this encrypted to
 * something Chrome will silently discard" without either a real push service or
 * a known-answer test. RFC 8291 §5 gives a complete worked example — fixed
 * receiver keys, fixed sender keys, a fixed salt and the exact expected body —
 * and `db/notificationtest.js` runs THIS code against it and compares byte for
 * byte. That is why `encrypt()` accepts an optional salt and sender keypair: not
 * because anything in production should ever supply them (it must not — a reused
 * salt or a reused ephemeral key is a real cryptographic failure), but because a
 * vector with no way to inject its inputs cannot be run.
 *
 * WHAT THE SHAPE OF THE THING ACTUALLY IS
 * -----------------------------------------------------------------------------
 * A push message is encrypted end-to-end between the COUNCIL'S SERVER and the
 * RESIDENT'S BROWSER. The push service in the middle (Google's FCM, Mozilla's
 * autopush, Apple's web push) is deliberately untrusted: it routes an opaque
 * blob it cannot read. That is the property that makes push acceptable for
 * council correspondence at all, and it is worth stating plainly because it is
 * the opposite of how email and SMS work in this product — those hand the whole
 * message in clear text to a third party.
 *
 * The key agreement is ECDH on P-256 between an EPHEMERAL server keypair (new
 * for every single message) and the public key the browser generated when the
 * resident subscribed. Mixed in is `auth`, a 16-byte secret the browser also
 * generated and shared only with us — it is what stops a push service that has
 * the endpoint and the public key from being able to forge a message the browser
 * would accept.
 *
 * The whole derivation, from RFC 8291 §3.4:
 *
 *     ecdh_secret = ECDH(as_private, ua_public)
 *     PRK_key     = HMAC-SHA256(auth_secret, ecdh_secret)
 *     key_info    = "WebPush: info" || 0x00 || ua_public || as_public
 *     IKM         = HMAC-SHA256(PRK_key, key_info || 0x01)
 *     PRK         = HMAC-SHA256(salt, IKM)
 *     CEK         = HMAC-SHA256(PRK, "Content-Encoding: aes128gcm" || 0x00 || 0x01)[0..16]
 *     NONCE       = HMAC-SHA256(PRK, "Content-Encoding: nonce"     || 0x00 || 0x01)[0..12]
 *
 * and the body on the wire is the RFC 8188 `aes128gcm` content coding:
 *
 *     salt (16) | record size (4, big-endian) | key id length (1) | as_public (65) | ciphertext
 *
 * The single most common way to get this wrong is the padding. RFC 8188 records
 * end with a delimiter byte INSIDE the encrypted plaintext: 0x02 for the last
 * record, 0x01 for any other. We always send exactly one record, so the byte is
 * always 0x02, and it is appended before encryption, not after.
 * ========================================================================== */
import { createCipheriv, createDecipheriv, createECDH, createHmac, randomBytes } from 'node:crypto';

/** RFC 8188's content coding, and the labels the derivation is salted with. */
const CONTENT_ENCODING = 'aes128gcm';
const KEY_INFO_LABEL = Buffer.from('WebPush: info\0', 'utf8');
const CEK_INFO = Buffer.concat([Buffer.from(`Content-Encoding: ${CONTENT_ENCODING}\0`, 'utf8'), Buffer.from([1])]);
const NONCE_INFO = Buffer.concat([Buffer.from('Content-Encoding: nonce\0', 'utf8'), Buffer.from([1])]);

/** An uncompressed P-256 point: 0x04 || X(32) || Y(32). */
const P256_PUBLIC_LEN = 65;
/** The `auth` secret a browser generates with the subscription. */
const AUTH_SECRET_LEN = 16;
const SALT_LEN = 16;
const AES_KEY_LEN = 16;
const NONCE_LEN = 12;
const GCM_TAG_LEN = 16;

/**
 * The record size we advertise. 4096 is what every implementation uses and what
 * the RFC's own example uses, and since we never send more than one record it is
 * simply the ceiling on how big that record may be.
 *
 * The practical payload limit falls out of it: 4096 minus the 86-byte header,
 * minus the 16-byte GCM tag, minus the one padding byte = 3993 bytes of
 * plaintext. Push services enforce their own limit at or below 4096 on the whole
 * body, so exceeding it is not a soft failure — the request is rejected.
 */
const RECORD_SIZE = 4096;
export const MAX_PAYLOAD_BYTES = 3993;

/** base64url, without padding — the encoding every part of Web Push uses. */
export function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Decode base64url OR standard base64.
 *
 * Both are accepted deliberately. `p256dh` and `auth` arrive from
 * `PushSubscription.toJSON()` in a browser, which produces base64url — but they
 * pass through the app's JSON, a text column and (in a council's case) whatever
 * a support person may have pasted, and a subscription rejected because somebody
 * sent the standard alphabet would be an unexplainable "push just doesn't work
 * for that resident".
 */
export function unb64url(s: string): Buffer {
  return Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/**
 * HKDF (RFC 5869), the two-step form, written out rather than using
 * `crypto.hkdfSync`.
 *
 * Not for want of the built-in: RFC 8291's derivation uses HKDF-Extract and
 * HKDF-Expand as separate steps with a different salt and IKM at each, and the
 * intermediate values (PRK_key, IKM, PRK) are exactly what the RFC's worked
 * example publishes. Keeping the two halves separate means each named value in
 * the specification has a named value here, which is what makes the vector
 * debuggable when it does not match.
 */
function hkdfExtract(salt: Buffer, ikm: Buffer): Buffer {
  return createHmac('sha256', salt).update(ikm).digest();
}

/**
 * HKDF-Expand for one block only. Every output Web Push asks for is 32 bytes or
 * fewer, so the counter never passes 0x01 and the multi-block loop would be
 * unreachable code — which is worse than not writing it, because unreachable
 * crypto code is untested crypto code. `info` here already carries its trailing
 * 0x01 counter byte, matching how the RFC writes the inputs.
 */
function hkdfExpandOneBlock(prk: Buffer, infoWithCounter: Buffer, length: number): Buffer {
  if (length > 32) throw new Error('HKDF: this implementation only produces one block');
  return createHmac('sha256', prk).update(infoWithCounter).digest().subarray(0, length);
}

export type EncryptResult = {
  /** The complete `aes128gcm` body: header + ciphertext. This is the HTTP body. */
  body: Buffer;
  /** The ephemeral server public key used, uncompressed. Useful for tests. */
  serverPublicKey: Buffer;
  /** The salt used, so a test can assert against a fixed one. */
  salt: Buffer;
};

/**
 * Encrypt one push message for one subscription.
 *
 * `p256dh` and `auth` are the subscription's own keys, base64url as the browser
 * produced them. `payload` is the plaintext — for this product, a small JSON
 * object; see push.service.ts for the rule about what is allowed to be in it.
 *
 * `salt` and `serverKeys` exist ONLY for the RFC 8291 §5 known-answer test.
 * Production must never pass them: the salt must be fresh per message, and
 * reusing an ephemeral ECDH keypair across messages hands anyone who recovers
 * one message's key material every other message encrypted with it.
 */
export function encrypt(opts: {
  p256dh: string;
  auth: string;
  payload: Buffer | string;
  salt?: Buffer;
  serverKeys?: { privateKey: Buffer; publicKey: Buffer };
}): EncryptResult {
  const uaPublic = unb64url(opts.p256dh);
  const authSecret = unb64url(opts.auth);
  const plaintext = Buffer.isBuffer(opts.payload) ? opts.payload : Buffer.from(opts.payload, 'utf8');

  // Validated rather than assumed. A subscription row is written from data the
  // browser sent us; a truncated or mangled key would otherwise surface as an
  // opaque OpenSSL error inside a background job, which is the hardest possible
  // place to read it.
  if (uaPublic.length !== P256_PUBLIC_LEN || uaPublic[0] !== 0x04) {
    throw new Error(`Push subscription key (p256dh) is not a 65-byte uncompressed P-256 point`);
  }
  if (authSecret.length !== AUTH_SECRET_LEN) {
    throw new Error(`Push subscription auth secret is not ${AUTH_SECRET_LEN} bytes`);
  }
  if (plaintext.length > MAX_PAYLOAD_BYTES) {
    throw new Error(`Push payload is ${plaintext.length} bytes; the limit is ${MAX_PAYLOAD_BYTES}`);
  }

  // The ephemeral sender keypair — new for every message unless a test pins it.
  const ecdh = createECDH('prime256v1');
  if (opts.serverKeys) ecdh.setPrivateKey(opts.serverKeys.privateKey);
  else ecdh.generateKeys();
  const asPublic = opts.serverKeys ? opts.serverKeys.publicKey : ecdh.getPublicKey();
  const salt = opts.salt || randomBytes(SALT_LEN);

  const ecdhSecret = ecdh.computeSecret(uaPublic);

  // RFC 8291 §3.4. The auth secret is the SALT of the first extract, not the
  // input keying material — getting those two the wrong way round produces a
  // perfectly valid-looking key that decrypts nowhere.
  const prkKey = hkdfExtract(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([KEY_INFO_LABEL, uaPublic, asPublic, Buffer.from([1])]);
  const ikm = hkdfExpandOneBlock(prkKey, keyInfo, 32);

  const prk = hkdfExtract(salt, ikm);
  const cek = hkdfExpandOneBlock(prk, CEK_INFO, AES_KEY_LEN);
  const nonce = hkdfExpandOneBlock(prk, NONCE_INFO, NONCE_LEN);

  // RFC 8188 §2: the delimiter is part of the PLAINTEXT and 0x02 marks the last
  // (here, only) record.
  const padded = Buffer.concat([plaintext, Buffer.from([2])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  // RFC 8188 §2.1 header: salt | rs (uint32 BE) | idlen (uint8) | keyid.
  // For Web Push the key id IS the ephemeral public key, which is how the
  // browser knows which key to run ECDH against.
  const header = Buffer.alloc(SALT_LEN + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, SALT_LEN);
  header.writeUInt8(asPublic.length, SALT_LEN + 4);

  return { body: Buffer.concat([header, asPublic, ciphertext]), serverPublicKey: asPublic, salt };
}

/**
 * Decrypt an `aes128gcm` body with the SUBSCRIBER's private key.
 *
 * The council's server never holds a subscriber private key, so nothing in
 * production calls this. It ships anyway, in the same file as the encryptor, for
 * one reason: it is the only way to prove the encryptor. `db/notificationtest.js`
 * stands up a mock push service, lets a real notification travel the real path
 * through the real job queue, and then decrypts what arrives and compares it to
 * what was sent. A test that asserted only "a request was made with some bytes"
 * would pass just as happily against a broken cipher.
 *
 * Keeping it beside the encryptor rather than in the test also keeps the two
 * halves honest about the wire format: a header change that broke real browsers
 * would break this too, in the same commit.
 */
export function decrypt(opts: { body: Buffer; uaPrivateKey: Buffer; auth: string | Buffer }): Buffer {
  const body = opts.body;
  if (body.length < SALT_LEN + 4 + 1) throw new Error('Push body is too short to contain a header');
  const salt = body.subarray(0, SALT_LEN);
  const idLen = body.readUInt8(SALT_LEN + 4);
  const keyStart = SALT_LEN + 4 + 1;
  const asPublic = body.subarray(keyStart, keyStart + idLen);
  const ciphertext = body.subarray(keyStart + idLen);
  if (ciphertext.length <= GCM_TAG_LEN) throw new Error('Push body carries no ciphertext');

  const authSecret = Buffer.isBuffer(opts.auth) ? opts.auth : unb64url(opts.auth);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(opts.uaPrivateKey);
  const uaPublic = ecdh.getPublicKey();

  const ecdhSecret = ecdh.computeSecret(asPublic);
  const prkKey = hkdfExtract(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([KEY_INFO_LABEL, uaPublic, asPublic, Buffer.from([1])]);
  const ikm = hkdfExpandOneBlock(prkKey, keyInfo, 32);
  const prk = hkdfExtract(salt, ikm);
  const cek = hkdfExpandOneBlock(prk, CEK_INFO, AES_KEY_LEN);
  const nonce = hkdfExpandOneBlock(prk, NONCE_INFO, NONCE_LEN);

  const tag = ciphertext.subarray(ciphertext.length - GCM_TAG_LEN);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - GCM_TAG_LEN)),
    decipher.final(),
  ]);

  // Strip the RFC 8188 delimiter and any zero padding after it. A record that
  // does not end in a delimiter is malformed, and saying so is better than
  // returning a plaintext with a stray byte on the end.
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  if (end < 0 || (padded[end] !== 1 && padded[end] !== 2)) throw new Error('Push record has no padding delimiter');
  return padded.subarray(0, end);
}
