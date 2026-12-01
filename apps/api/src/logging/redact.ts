/**
 * Redaction for the log FILE.
 *
 * ## Why this file exists at all
 *
 * A log file is the one copy of your data that lives outside every access
 * control the product has. Nothing in LGERP protects it: it is a flat file on a
 * council server, it gets copied into a support email, it gets picked up by
 * whatever backs up the folder, and it survives long after the account that
 * produced the line was deleted. Writing a mailbox password, a session token or
 * a resident's mobile number into it undoes work done everywhere else — the
 * email settings screen goes to real trouble never to hand a password back to
 * the browser, and it would be absurd for the same password to end up in
 * `logs\lgerp-api.log` because a connection error stringified the config.
 *
 * ## The primary defence is structural, not textual
 *
 * The strongest thing here is what is NOT logged: the HTTP access line records
 * the method, the route, the status and the duration, and of the query string
 * only the PARAMETER NAMES. Request bodies, response bodies and query VALUES
 * are never written to the file by this system at all. A resident's search for
 * "Smith, 9 Poplar Avenue" cannot leak from a place it never reaches.
 *
 * These patterns are the second line: they scrub the messages the application
 * itself produces, which no one can audit in advance because they are written
 * by hand in a hundred services and may embed anything.
 *
 * ## What is redacted, and what deliberately is not
 *
 *  - Secrets by KEY name (password, token, secret, api key, authorization,
 *    cookie, client secret, TFN, BSB, account number …) in the common
 *    `key=value`, `key: value` and `"key": "value"` shapes.
 *  - `Bearer <token>` anywhere, JWT-shaped strings, and the password inside a
 *    connection string (`postgres://user:pass@host`).
 *  - Long opaque blobs (base64/hex, 40+ characters) — attachment payloads,
 *    API keys, hashes.
 *  - Email addresses: the local part is masked, the domain is kept
 *    (`j***@council.nsw.gov.au`). An operator diagnosing mail needs the domain;
 *    nobody needs the resident.
 *  - Australian phone and mobile numbers.
 *  - Card numbers: 13–19 digit runs that pass a Luhn check. Deliberately Luhn-
 *    gated so a 13-digit epoch timestamp or a reference number is not mangled.
 *
 * NOT redacted, and this is a deliberate limit that must be stated rather than
 * implied: a person's NAME and a STREET ADDRESS are ordinary words and cannot
 * be recognised by pattern. The protection against those is the structural one
 * above — do not log a record, log its id — plus the fact that this file only
 * ever sees messages the application chose to write.
 */

/** Keys whose value is a secret or a direct identifier, in any casing. */
const SENSITIVE_KEY = String.raw`(?:password|passwd|pwd|pass|secret|client_?secret|token|access_?token|refresh_?token|id_?token|api_?key|apikey|authorization|auth|cookie|set-?cookie|credential|private_?key|session|bearer|otp|pin|tfn|tax_?file_?number|abn|bsb|account_?number|card_?number|cvv|data_?base64|databasebase64)`;

const RULES: Array<[RegExp, string | ((...m: string[]) => string)]> = [
  // "Authorization: Bearer eyJ…" / "bearer abc123" wherever it appears.
  [/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]'],
  // JSON: "password": "hunter2"  →  "password": "[redacted]"
  [new RegExp(String.raw`("${SENSITIVE_KEY}"\s*:\s*)"(?:[^"\\]|\\.)*"`, 'gi'), '$1"[redacted]"'],
  // JSON with a non-string value: "token": 12345. Objects and arrays are left
  // alone deliberately — swallowing an opening brace would corrupt the rest of
  // the line, and a nested object's own sensitive keys are caught by the rule
  // above on their own terms.
  [new RegExp(String.raw`("${SENSITIVE_KEY}"\s*:\s*)(?!["{[])[^,}\s]+`, 'gi'), '$1"[redacted]"'],
  // key=value in a query string, a connection string or a message.
  [new RegExp(String.raw`\b(${SENSITIVE_KEY})(\s*=\s*)("[^"]*"|'[^']*'|[^\s,;&)]+)`, 'gi'), '$1$2[redacted]'],
  // key: value in prose ("password: hunter2"), stopping at the end of the word run.
  [new RegExp(String.raw`\b(${SENSITIVE_KEY})(\s*:\s+)(?!\/\/)([^\s,;)]+)`, 'gi'), '$1$2[redacted]'],
  // The password inside any URL with credentials — postgres://, smtp://, https://.
  [/([a-z][a-z0-9+.-]*:\/\/[^\s:@/]+):[^\s@/]+@/gi, '$1:[redacted]@'],
  // JWT: three dot-separated base64url segments beginning with a JSON header.
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, '[redacted:jwt]'],
];

/** Base64/hex blobs long enough to be a key, a hash or a file — never a word. */
const BLOB = /\b[A-Za-z0-9+/_-]{40,}={0,2}\b/g;

/** Email addresses: keep the domain, mask who it belongs to. */
const EMAIL = /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;

/** Australian landline / mobile, with or without +61, spaces, dashes, brackets. */
const AU_PHONE = /(?<![\d-])(?:\+?61[ -]?|0)[2-478](?:[ -]?\(?\d\)?){8}(?![\d-])/g;

/** A digit run long enough to be a payment card. Luhn-checked before redacting. */
const LONG_DIGITS = /(?<![\d-])\d{13,19}(?![\d-])/g;

function luhn(value: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = value.length - 1; i >= 0; i--) {
    let d = value.charCodeAt(i) - 48;
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/**
 * Scrub one rendered log line. Never throws: a redaction bug must not be able to
 * take down the process that was only trying to write a log line, so the whole
 * pass is guarded and the worst case is that the line is dropped in favour of a
 * marker rather than written unredacted.
 */
export function redact(line: string): string {
  if (!line) return line;
  try {
    let out = line;
    for (const [re, to] of RULES) out = out.replace(re, to as any);
    out = out.replace(BLOB, (m) => `[redacted:${m.length} chars]`);
    out = out.replace(EMAIL, (_m, first: string, domain: string) => `${first}***${domain}`);
    out = out.replace(AU_PHONE, '[redacted:phone]');
    out = out.replace(LONG_DIGITS, (m) => (luhn(m) ? '[redacted:card]' : m));
    return out;
  } catch {
    // Fail CLOSED. If the scrubber itself broke, the unredacted line is exactly
    // what must not be written.
    return '[log line withheld: redaction failed]';
  }
}
