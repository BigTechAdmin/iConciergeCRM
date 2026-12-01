/* =============================================================================
 * OpenID Connect ID-token verification, written against node:crypto.
 *
 * WHY THIS EXISTS RATHER THAN `jsonwebtoken` + `jwks-rsa`
 * The delivered package installs on a council machine that may have no internet.
 * Every runtime dependency is a deployment risk, and this one would be a
 * dependency in the authentication path. `node:crypto` can already import a JWK
 * (`createPublicKey({ key, format: 'jwk' })`) and verify an RSA-PKCS1-v1.5
 * signature, which is the whole of what a JWT library does here.
 *
 * That trade is only acceptable if this file is written as if it were the
 * library, so:
 *   * the algorithm is taken from an ALLOW-LIST, never from the token;
 *   * `alg: none` and every HMAC algorithm are refused before anything else,
 *     because an `alg: none` token and an HS256 token signed with the PUBLIC key
 *     are the two classic ways a hand-rolled verifier hands an attacker an
 *     administrator session;
 *   * every claim OIDC Core §3.1.3.7 requires is checked — iss, aud, azp, exp,
 *     nbf, iat, nonce, sub — and each failure says which one, so a
 *     misconfiguration is diagnosable from the log rather than being "sign-in
 *     failed";
 *   * the failure cases are tested at least as hard as the success case (see
 *     the SSO sections of db/authtest.js).
 *
 * Pure functions only: no Nest, no database, no network. The caller supplies the
 * JWKS it fetched.
 * ===========================================================================*/
import { createPublicKey, verify as cryptoVerify, KeyObject } from 'crypto';

export interface Jwk {
  kty: string;
  kid?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
  [k: string]: unknown;
}

/**
 * The only signature algorithms accepted, mapped to their OpenSSL digest name.
 *
 * RS256 is what Entra ID, Okta, Google, Keycloak and ADFS all issue. RS384/RS512
 * are here because they cost nothing to support and an on-premise ADFS can be
 * configured for them. Deliberately absent:
 *   * `none`  — an unsigned token; accepting it means anyone can mint an admin.
 *   * HS*     — symmetric. The "key" would be the IdP's PUBLIC signing key,
 *               which anyone can fetch, so an HS256 token is forgeable by the
 *               world. This is the single most common JWT verifier bug.
 *   * PS / ES — fine algorithms, but no provider in scope issues them and an
 *               untested branch in an auth path is a liability, not a feature.
 */
const ALLOWED_ALGS: Record<string, string> = {
  RS256: 'RSA-SHA256',
  RS384: 'RSA-SHA384',
  RS512: 'RSA-SHA512',
};

/** Thrown for every verification failure. `reason` is a short stable code so a
 *  screen or a test can branch on it without matching English. */
export class IdTokenError extends Error {
  constructor(public readonly reason: string, message: string) {
    super(message);
    this.name = 'IdTokenError';
  }
}

function b64urlToBuffer(part: string): Buffer {
  // Reject anything outside the base64url alphabet rather than letting Buffer
  // quietly skip it: "eyJ...garbage" must be a malformed token, not a token
  // whose trailing bytes were silently dropped.
  if (!/^[A-Za-z0-9_-]*$/.test(part)) throw new IdTokenError('malformed', 'The identity token is not correctly encoded.');
  return Buffer.from(part, 'base64url');
}

export interface DecodedJwt {
  header: Record<string, any>;
  payload: Record<string, any>;
  signingInput: string;
  signature: Buffer;
}

/** Split and parse a compact JWS. Does NOT verify anything — the name says so. */
export function decodeJwt(token: string): DecodedJwt {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3) throw new IdTokenError('malformed', 'The identity token is not a JSON Web Token.');
  let header: any, payload: any;
  try {
    header = JSON.parse(b64urlToBuffer(parts[0]).toString('utf8'));
    payload = JSON.parse(b64urlToBuffer(parts[1]).toString('utf8'));
  } catch {
    throw new IdTokenError('malformed', 'The identity token could not be read.');
  }
  if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object') {
    throw new IdTokenError('malformed', 'The identity token could not be read.');
  }
  return { header, payload, signingInput: `${parts[0]}.${parts[1]}`, signature: b64urlToBuffer(parts[2]) };
}

/** Import a JWKS entry as a public key, refusing anything that is not an RSA
 *  signing key. A JWKS is fetched over the network; treat every field as hostile. */
function importRsaJwk(jwk: Jwk): KeyObject {
  if (jwk.kty !== 'RSA') throw new IdTokenError('key_type', 'The provider offered a signing key of an unsupported type.');
  if (jwk.use && jwk.use !== 'sig') throw new IdTokenError('key_use', 'The provider offered an encryption key where a signing key was expected.');
  if (typeof jwk.n !== 'string' || typeof jwk.e !== 'string') throw new IdTokenError('key_type', 'The provider signing key is incomplete.');
  try {
    return createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e } as any, format: 'jwk' });
  } catch {
    throw new IdTokenError('key_type', 'The provider signing key could not be read.');
  }
}

/**
 * Pick the JWKS key that signed this token.
 *
 * `kid` is how key ROTATION works: a provider publishes the new key alongside
 * the old one, starts signing with the new `kid`, and retires the old one days
 * later. A verifier that ignores `kid` and tries "the first RSA key" breaks the
 * moment there are two, which is exactly when a rotation is in progress — i.e.
 * it fails for everyone at once and nobody knows why.
 *
 * Returns null (rather than throwing) when the kid is simply not in the set, so
 * the caller can refresh the JWKS once and retry — that is the rotation path.
 */
export function selectJwk(jwks: Jwk[], kid?: string): Jwk | null {
  const rsa = (jwks || []).filter((k) => k && k.kty === 'RSA' && (!k.use || k.use === 'sig'));
  if (kid) return rsa.find((k) => k.kid === kid) ?? null;
  // No `kid` in the header is legal but unusual. It is only unambiguous when the
  // provider publishes exactly one signing key; with several, guessing would
  // mean trying each in turn, which is how a verifier ends up accepting a token
  // signed by a key that was never meant for tokens.
  return rsa.length === 1 ? rsa[0] : null;
}

/** Verify the RS* signature of a decoded token against one JWK. */
export function verifySignature(decoded: DecodedJwt, jwk: Jwk): boolean {
  const alg = String(decoded.header.alg || '');
  const digest = ALLOWED_ALGS[alg];
  if (!digest) return false;
  if (!decoded.signature.length) return false;
  const key = importRsaJwk(jwk);
  return cryptoVerify(digest, Buffer.from(decoded.signingInput, 'ascii'), key, decoded.signature);
}

export interface VerifyOptions {
  jwks: Jwk[];
  issuer: string;
  audience: string;
  nonce: string;
  /** Seconds of tolerance on exp/nbf/iat. 120s is the usual allowance for two
   *  machines that both think they are running NTP; wider starts to matter,
   *  because `exp` is the only thing bounding a stolen token's usefulness. */
  clockSkewSec?: number;
  nowMs?: number;
}

/**
 * Full ID-token verification, in the order the checks have to happen: reject the
 * algorithm before touching a key, verify the signature before believing a
 * single claim, then check the claims.
 */
export function verifyIdToken(token: string, opts: VerifyOptions): Record<string, any> {
  const decoded = decodeJwt(token);

  // 1. Algorithm — from the allow-list, never from the token. This is the check
  //    that makes `alg: none` and `alg: HS256` (signed with the public key) fail
  //    before any key material is selected, which is the only safe order.
  const alg = String(decoded.header.alg || '');
  if (!ALLOWED_ALGS[alg]) {
    throw new IdTokenError('alg', `The identity token uses an unacceptable signature algorithm (${alg || 'none'}).`);
  }
  if (decoded.header.crit) {
    // "crit" means "you MUST understand these extensions". We understand none of
    // them, so the honest response is to refuse rather than to ignore it.
    throw new IdTokenError('crit', 'The identity token requires an extension this system does not implement.');
  }

  // 2. Signature.
  const jwk = selectJwk(opts.jwks, decoded.header.kid);
  if (!jwk) throw new IdTokenError('unknown_kid', 'The identity token was signed with a key this system does not have.');
  if (!verifySignature(decoded, jwk)) {
    throw new IdTokenError('signature', 'The identity token signature is not valid.');
  }

  // 3. Claims. Everything below is only trustworthy because step 2 passed.
  const p = decoded.payload;
  const skew = opts.clockSkewSec ?? 120;
  const now = Math.floor((opts.nowMs ?? Date.now()) / 1000);

  if (p.iss !== opts.issuer) {
    throw new IdTokenError('iss', 'The identity token was issued by a different provider than the one configured.');
  }

  // aud may be a string or an array; azp is required to be us when it is present
  // or when there are several audiences (OIDC Core §3.1.3.7 items 3 and 4).
  const aud = Array.isArray(p.aud) ? p.aud : [p.aud];
  if (!aud.includes(opts.audience)) {
    throw new IdTokenError('aud', 'The identity token was issued for a different application.');
  }
  if ((aud.length > 1 || p.azp !== undefined) && p.azp !== opts.audience) {
    throw new IdTokenError('azp', 'The identity token was issued for a different application.');
  }

  if (typeof p.exp !== 'number') throw new IdTokenError('exp', 'The identity token has no expiry.');
  if (now > p.exp + skew) throw new IdTokenError('expired', 'The identity token has expired. Please sign in again.');
  if (typeof p.nbf === 'number' && now + skew < p.nbf) throw new IdTokenError('nbf', 'The identity token is not valid yet — check the server clock.');
  if (typeof p.iat !== 'number') throw new IdTokenError('iat', 'The identity token has no issued-at time.');
  if (now + skew < p.iat) throw new IdTokenError('iat', 'The identity token was issued in the future — check the server clock.');

  // The nonce ties this token to the sign-in this browser actually started. It
  // is what stops a token captured (or replayed) from another sign-in being
  // presented here — see the note on single-use state in oidc.service.ts.
  if (!p.nonce || typeof p.nonce !== 'string') throw new IdTokenError('nonce', 'The identity token is missing the sign-in nonce.');
  if (p.nonce !== opts.nonce) throw new IdTokenError('nonce', 'This sign-in could not be matched to the request that started it.');

  if (!p.sub || typeof p.sub !== 'string') throw new IdTokenError('sub', 'The identity token does not identify a user.');

  return p;
}
