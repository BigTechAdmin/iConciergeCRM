/* =============================================================================
 * TOTP (RFC 6238) / HOTP (RFC 4226) and RFC 4648 Base32 — hand-written.
 *
 * WHY HAND-WRITTEN
 * LGERP is delivered as an offline zip and installed on a council machine that
 * may have no internet at all, so every runtime dependency is a deployment risk
 * (see ttl-cache.ts for the same reasoning). `otplib` / `speakeasy` would each
 * pull a small tree of packages to do about eighty lines of arithmetic that
 * `node:crypto` already provides the hard part of. So: no new dependency.
 *
 * Because it is hand-written, it is asserted against the PUBLISHED TEST VECTORS
 * in RFC 6238 Appendix B — all eighteen of them, across SHA-1, SHA-256 and
 * SHA-512 — in db/authtest.js. That is not decoration: an off-by-one in the
 * counter encoding or a wrong dynamic-truncation mask produces codes that look
 * plausible and match nothing an authenticator app generates, and the only way
 * to find that out otherwise is a support call from someone locked out.
 *
 * Nothing in here touches the database or Nest; it is deliberately pure so the
 * test suite can require the compiled file directly and check the vectors.
 * ===========================================================================*/
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/** Digest algorithms an authenticator app might be asked for. */
export type TotpAlgorithm = 'sha1' | 'sha256' | 'sha512';

/** Product defaults. 6 digits / 30s / SHA-1 is what Microsoft Authenticator,
 *  Google Authenticator, 1Password and Authy all implement; anything else is a
 *  standards-compliant way of generating support calls. */
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_ALGORITHM: TotpAlgorithm = 'sha1';

/**
 * Clock-skew tolerance, in 30-second steps, either side of "now".
 *
 * ±1 step = a 90-second acceptance window (previous, current, next).
 *
 * WHY 1 AND NOT 2 OR 3
 *  - RFC 6238 §5.2 says the validation server SHOULD accept at most one time
 *    step of skew, and gives the reason: every extra step multiplies the number
 *    of codes that are valid at any instant.
 *  - At 6 digits there are 1,000,000 codes. ±1 makes 3 of them live at once, so
 *    a blind guess succeeds 3 times in a million. With the endpoint's rate limit
 *    (a handful of tries a minute per IP) plus the per-account lockout after 5
 *    failures, that is not a reachable attack. ±3 (7 live codes) more than
 *    doubles it for no user-visible benefit.
 *  - The support-call argument for a wider window is weaker than it looks. A
 *    phone gets its clock from the mobile network or NTP and is essentially
 *    never more than a couple of seconds out; the drift that actually causes
 *    "my code doesn't work" is on the SERVER, and a server two minutes out is
 *    not fixed by ±2 either — it is fixed by turning on time sync, which is why
 *    the failure message says so.
 *  - A user typing a code that expires while they type is already covered: the
 *    previous step stays valid for the whole of the next one.
 */
export const TOTP_SKEW_STEPS = 1;

// ---- RFC 4648 Base32 (no padding on output; tolerant on input) --------------
// Base32 rather than hex or base64 because that is what the otpauth:// URI
// format specifies and what every authenticator app can read from a QR code or
// accept when typed in by hand.
const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32_ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  // Tolerant on input on purpose: people re-type these by hand off a screen, so
  // spaces, hyphens, lower case and '=' padding are all accepted. Anything that
  // is not a Base32 symbol after that is an error rather than something to
  // silently skip — silently skipping turns a typo into "your code is wrong".
  const clean = input.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('Not a valid Base32 secret');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}

// ---- HOTP / TOTP ------------------------------------------------------------

/** The 8-byte big-endian counter RFC 4226 §5.1 requires. BigInt because a
 *  64-bit step is legitimate (RFC 6238's last vector is T = 20,000,000,000). */
function counterBuffer(counter: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(counter);
  return b;
}

/** RFC 4226 HOTP over an arbitrary digest, returning a zero-padded code. */
export function hotp(secret: Buffer, counter: bigint, digits = TOTP_DIGITS, algorithm: TotpAlgorithm = TOTP_ALGORITHM): string {
  const mac = createHmac(algorithm, secret).update(counterBuffer(counter)).digest();
  // Dynamic truncation (RFC 4226 §5.3): the low nibble of the LAST byte selects
  // the offset, and the top bit of the selected word is masked off so the result
  // is a positive 31-bit integer on every platform.
  const offset = mac[mac.length - 1] & 0x0f;
  const bin =
    ((mac[offset] & 0x7f) << 24) |
    ((mac[offset + 1] & 0xff) << 16) |
    ((mac[offset + 2] & 0xff) << 8) |
    (mac[offset + 3] & 0xff);
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** The RFC 6238 time step for a given instant. T0 is 0 for everything real. */
export function totpStep(atSeconds: number, period = TOTP_PERIOD_SECONDS, t0 = 0): bigint {
  return BigInt(Math.floor((atSeconds - t0) / period));
}

/** The code for a raw secret at an instant (seconds since the epoch). */
export function totpAt(
  secret: Buffer,
  atSeconds: number,
  opts: { period?: number; digits?: number; algorithm?: TotpAlgorithm; t0?: number } = {},
): string {
  const { period = TOTP_PERIOD_SECONDS, digits = TOTP_DIGITS, algorithm = TOTP_ALGORITHM, t0 = 0 } = opts;
  return hotp(secret, totpStep(atSeconds, period, t0), digits, algorithm);
}

/** Convenience for the product path: base32 secret in, current code out. */
export function totpNow(secretBase32: string, atMs = Date.now()): string {
  return totpAt(base32Decode(secretBase32), Math.floor(atMs / 1000));
}

/**
 * Verify a submitted code against a Base32 secret.
 *
 * Returns the STEP the code matched, or null. The step is the caller's business:
 * it is what makes replay protection possible (store the highest step accepted
 * and refuse anything at or below it), and returning it rather than a bare
 * boolean is the only reason this function can be used safely.
 *
 * The comparison is constant-time. A six-digit string compared with `===`
 * short-circuits on the first differing character, which is a genuine (if
 * fiddly) timing oracle when an attacker can make thousands of attempts; here
 * they cannot, but the constant-time compare costs nothing.
 */
export function verifyTotp(
  secretBase32: string,
  submitted: string,
  opts: { atMs?: number; skewSteps?: number; period?: number; digits?: number; algorithm?: TotpAlgorithm } = {},
): { step: number } | null {
  const digits = opts.digits ?? TOTP_DIGITS;
  const code = String(submitted ?? '').replace(/\s/g, '');
  if (!new RegExp(`^\\d{${digits}}$`).test(code)) return null;
  let secret: Buffer;
  try { secret = base32Decode(secretBase32); } catch { return null; }
  if (!secret.length) return null;

  const period = opts.period ?? TOTP_PERIOD_SECONDS;
  const skew = opts.skewSteps ?? TOTP_SKEW_STEPS;
  const nowStep = totpStep(Math.floor((opts.atMs ?? Date.now()) / 1000), period);
  const submittedBuf = Buffer.from(code, 'utf8');
  // Oldest step first, so a caller enforcing "step must be greater than the last
  // accepted" gets deterministic behaviour rather than depending on scan order.
  for (let d = -skew; d <= skew; d++) {
    const step = nowStep + BigInt(d);
    if (step < 0n) continue;
    const expected = Buffer.from(hotp(secret, step, digits, opts.algorithm ?? TOTP_ALGORITHM), 'utf8');
    if (expected.length === submittedBuf.length && timingSafeEqual(expected, submittedBuf)) return { step: Number(step) };
  }
  return null;
}

// ---- Enrolment helpers ------------------------------------------------------

/**
 * A fresh shared secret. 20 bytes = 160 bits, which is the size RFC 4226 §4 R6
 * recommends and the size every authenticator app expects for SHA-1.
 */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

/**
 * The otpauth:// URI an authenticator app reads from the QR code.
 *
 * The issuer appears twice on purpose — once in the label prefix and once as a
 * parameter. Old versions of Google Authenticator read only the label; current
 * apps read the parameter; both is what the (de facto) Key Uri Format spec says
 * to do, and it is what makes the entry show up as "Armidale LGERP (j.smith)"
 * rather than an anonymous six-digit box the user cannot identify a year later.
 */
export function otpauthUri(account: string, secretBase32: string, issuer: string): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer,
    algorithm: TOTP_ALGORITHM.toUpperCase(),
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/**
 * Single-use recovery codes, for the phone that fell in the lake.
 *
 * Crockford-ish base32 over the RFC 4648 alphabet minus nothing — the point of
 * the grouping is that a person reads these off a printout and types them under
 * stress. 10 codes × 10 characters ≈ 50 bits each, which is far beyond guessing
 * and still short enough to type.
 */
export function newRecoveryCodes(count = 10): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = base32Encode(randomBytes(7)).slice(0, 10);
    out.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return out;
}

/** Normalise a typed recovery code so "abcde fghij" matches "ABCDE-FGHIJ". */
export function normaliseRecoveryCode(code: string): string {
  const s = String(code ?? '').replace(/[\s-]/g, '').toUpperCase();
  return s.length === 10 ? `${s.slice(0, 5)}-${s.slice(5)}` : s;
}
