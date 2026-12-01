import { COMMON_PASSWORDS, COMMON_PASSWORD_COUNT } from './common-passwords';

/* =============================================================================
 * The password rules — one implementation, used by staff and residents alike.
 *
 * THE STANDARD WE ARGUE FROM
 * -----------------------------------------------------------------------------
 * NIST SP 800-63B. It is the reference an ISO 27001 auditor will accept for
 * "the organisation's password rules are defensible", and — this is the part
 * people get wrong — it is deliberately NOT "three character classes and change
 * it every ninety days". Its two headline instructions to a verifier are:
 *
 *   SHALL   compare the chosen password against a blocklist of commonly used,
 *           expected or compromised values, and refuse a match;
 *   SHALL NOT impose composition rules, and SHALL NOT require arbitrary periodic
 *           rotation.
 *
 * The reasoning behind the second is empirical and it is the reason this file
 * looks the way it does. Composition rules do not make people choose better
 * passwords; they make people choose `Password1!`. Forced expiry does not evict
 * an attacker who is already in; it turns `Password1!` into `Password2!` on a
 * ninety-day cadence and trains a workforce to write passwords on a sticky note
 * because they now change four times a year. Both controls transfer effort from
 * the attacker to the defender, which is the wrong direction.
 *
 * SO WHAT IS ACTUALLY ENFORCED HERE
 * -----------------------------------------------------------------------------
 *   1. A LENGTH FLOOR (`minLength`, default 8 — see auth-policy.service.ts for
 *      why 8 and how a council raises it). Length is the only requirement that
 *      is both cheap for the person and expensive for the attacker.
 *   2. THE BLOCKLIST, matched twice — the whole password, and the password with
 *      its leading/trailing digits and punctuation stripped and its leetspeak
 *      folded. The second pass is what makes composition rules unnecessary:
 *      `Passw0rd!23` is refused because it IS `password`.
 *   3. SEQUENCES AND REPEATS — `12345678`, `abcdefgh`, `qwertyui`, `aaaaaaaa`,
 *      `abcabcabc`. NIST names these explicitly alongside the breach corpus.
 *   4. CONTEXT — the person's own username, the local part of their email, the
 *      words of their name, the council's name and code, and the product's name.
 *      NIST calls these "context-specific words" and they are the ones a generic
 *      wordlist can never contain, because they are different at every council.
 *
 * And what is deliberately NOT enforced:
 *   • no required character classes;
 *   • no expiry (`password_changed_at` is RECORDED, so a council can report on
 *     password age for its ISMS, but nothing forces a change on a timer);
 *   • no ban on spaces, no ban on any Unicode character, no truncation the
 *     person is not told about.
 *
 * REUSE is checked one level up, in password.service.ts, because it needs the
 * database. It is not a NIST requirement; it is an ISO 27002 §5.17 expectation
 * and a near-universal council ISMS clause, and unlike expiry it costs the
 * person nothing on any change they were going to make anyway.
 *
 * This module is PURE — no database, no Nest, no I/O — so the same code answers
 * "may I set this?" on the write path and "how strong is this?" on the strength
 * meter, and the two can never disagree. A meter that says "Strong" about a
 * password the server then refuses is worse than no meter.
 * ===========================================================================*/

/** bcrypt — which is what pgcrypto's `crypt(…, gen_salt('bf',10))` is —
 *  silently ignores everything past the 72th BYTE of the input. A person who
 *  chose a 90-character passphrase would be protected by its first 72 bytes and
 *  never told. Refusing past the limit with a clear message is the honest
 *  option: it is still comfortably above the 64 characters NIST requires a
 *  verifier to accept, and it never lies about what is being stored. (The other
 *  fix — SHA-256 pre-hashing before bcrypt — changes the stored hash format for
 *  every existing account and is not something to slip into a security patch.) */
export const MAX_PASSWORD_BYTES = 72;

/** The floor under `minLength`. A council may raise the minimum; it may not
 *  lower it below the standard's own SHALL. */
export const ABSOLUTE_MIN_LENGTH = 8;
/** And a ceiling on the ceiling, so a fat-fingered "150" cannot lock a council
 *  out of ever setting a password again. */
export const MAX_MIN_LENGTH = 64;

export interface PasswordContext {
  /** The council's configured minimum (platform.auth_policy.password_min_length). */
  minLength: number;
  /**
   * Values belonging to THIS person: username, email address, display name.
   * Passed raw; tokenising and normalising is this module's job so every caller
   * cannot get it subtly different.
   */
  identifiers?: (string | null | undefined)[];
  /** The council's name and code, plus anything else organisation-specific. */
  organisation?: (string | null | undefined)[];
}

/** A machine-readable reason per failure, so the tests can assert that each
 *  specific rule fires rather than that "something was refused". */
export type PasswordReason =
  | 'too_short' | 'too_long' | 'blank'
  | 'common' | 'sequence' | 'repeat'
  | 'personal' | 'organisation';

export interface PasswordVerdict {
  ok: boolean;
  /** Every rule that failed, not just the first — an auditor asks "what does it
   *  check?", and a person retyping deserves to be told everything at once
   *  rather than one problem per attempt. */
  reasons: PasswordReason[];
  /** The single sentence to show. Written as advice, not as an accusation. */
  message: string | null;
  /** 0–4, for the meter. Meaningful even when `ok` is false. */
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Too short' | 'Weak' | 'Fair' | 'Good' | 'Strong';
  /** One short, POSITIVE suggestion. Never "you must"; always "this would help". */
  hint: string;
}

/* -----------------------------------------------------------------------------
 * Normalisation
 * -------------------------------------------------------------------------- */

/** Leetspeak folding, applied only when comparing against the blocklist. It is
 *  never applied to anything that is stored or hashed. */
const LEET: Record<string, string> = {
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '9': 'g',
  '@': 'a', '$': 's', '!': 'i', '+': 't', '|': 'l',
};

function fold(s: string): string {
  let out = '';
  for (const ch of s.toLowerCase()) out += LEET[ch] ?? ch;
  return out;
}

/**
 * The "base word" of a decorated password: the same string with any run of
 * digits and punctuation removed from EACH END, then leet-folded.
 *
 * Only the ends. Stripping internally would reduce `tin-roof-2026-lorikeet` to
 * `tinrooflorikeet` and then, one bad list entry later, start refusing genuine
 * passphrases. Ends-only is precisely the decoration people actually add.
 */
function baseWord(pw: string): string {
  const trimmed = pw.toLowerCase().replace(/^[^a-z]+/, '').replace(/[^a-z]+$/, '');
  return fold(trimmed);
}

/* -----------------------------------------------------------------------------
 * Sequences and repeats
 * -------------------------------------------------------------------------- */

/** Keyboard rows, forwards; each is also checked backwards. Included because
 *  `qwertyui` is not a sequence in any alphabet and is one of the most common
 *  passwords on earth. */
const WALKS = [
  'abcdefghijklmnopqrstuvwxyz',
  '01234567890',
  'qwertyuiop', 'asdfghjkl', 'zxcvbnm',
  'qazwsxedcrfvtgbyhnujmikolp',      // down-the-columns, the other common walk
  '!@#$%^&*()',
];

/** The longest run of the password that lies along one of those walks, in either
 *  direction. `abcdef` scores 6; `tin-roof` scores 2. */
function longestWalkRun(pw: string): number {
  const s = pw.toLowerCase();
  let best = 1;
  for (const walk of WALKS) {
    for (const track of [walk, [...walk].reverse().join('')]) {
      let run = 1;
      for (let i = 1; i < s.length; i++) {
        const prev = track.indexOf(s[i - 1]);
        const here = track.indexOf(s[i]);
        run = prev >= 0 && here === prev + 1 ? run + 1 : 1;
        if (run > best) best = run;
      }
    }
  }
  return best;
}

/** True when the whole password is one short unit typed over and over —
 *  `aaaaaaaa`, `abababab`, `abcabcabc`. Three repetitions is the threshold:
 *  two ("tintin") is a word people legitimately use. */
function isRepeatedUnit(pw: string): boolean {
  const s = pw.toLowerCase();
  for (let unit = 1; unit <= Math.floor(s.length / 3); unit++) {
    if (s.length % unit) continue;
    const head = s.slice(0, unit);
    if (head.repeat(s.length / unit) === s) return true;
  }
  return false;
}

/* -----------------------------------------------------------------------------
 * Context words
 * -------------------------------------------------------------------------- */

/**
 * Turn "Gloria Jean <gloria.jean@demo.nsw.gov.au>" into the words worth
 * comparing against: the whole local part, and each token of four characters or
 * more.
 *
 * FOUR, not three, and the reason is worth stating because it looks arbitrary:
 * a three-letter token is short enough to appear inside an unrelated password by
 * coincidence (`new` inside `newbie`, `ian` inside `guardian`), and a rule that
 * refuses a good password for a reason the person cannot see is a rule they
 * route around. Four is long enough that a hit is nearly always a real one.
 */
function contextWords(values: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const raw of values) {
    const v = String(raw ?? '').trim().toLowerCase();
    if (!v) continue;
    const local = v.includes('@') ? v.slice(0, v.indexOf('@')) : v;
    if (local.length >= 4) out.add(local);
    for (const token of local.split(/[^a-z0-9]+/)) {
      if (token.length >= 4) out.add(token);
    }
  }
  return [...out];
}

/** Does the password contain one of these words, or is it contained in one? The
 *  second direction matters: `glori` is not a safe password for `gloria`. */
function touchesContext(pw: string, words: string[]): boolean {
  const folded = fold(pw);
  const plain = pw.toLowerCase();
  return words.some((w) => folded.includes(w) || plain.includes(w) || w.includes(plain));
}

/* -----------------------------------------------------------------------------
 * The strength score
 * -------------------------------------------------------------------------- */

/**
 * A 0–4 score for the meter.
 *
 * Deliberately dominated by LENGTH, with only a small nudge for character
 * variety — because that is what the evidence says, and because a meter that
 * rewards variety teaches people to sprinkle a `!` on the end rather than to add
 * a word. A password that fails a hard rule is capped at 1 no matter how long it
 * is, so the meter can never contradict the server.
 */
function strengthScore(pw: string, hardFailure: boolean): 0 | 1 | 2 | 3 | 4 {
  if (!pw) return 0;
  if (hardFailure) return pw.length >= 12 ? 1 : 0;
  const classes =
    (/[a-z]/.test(pw) ? 1 : 0) + (/[A-Z]/.test(pw) ? 1 : 0) +
    (/[0-9]/.test(pw) ? 1 : 0) + (/[^A-Za-z0-9]/.test(pw) ? 1 : 0);
  // Distinct characters, so `aaaaaaaaaaaaaaaa` does not score as sixteen.
  const distinct = new Set(pw.toLowerCase()).size;
  const effective = Math.min(pw.length, distinct * 3) + (classes - 1) * 1.5;
  if (effective >= 20) return 4;
  if (effective >= 15) return 3;
  if (effective >= 11) return 2;
  return 1;
}

const LABELS: PasswordVerdict['label'][] = ['Too short', 'Weak', 'Fair', 'Good', 'Strong'];

/**
 * The one hint shown under the meter.
 *
 * Every branch is a suggestion, never a demand, and the top branch says nothing
 * at all — a meter that keeps talking after the answer is good is nagging, and
 * nagging is what makes people pick the shortest thing that gets past it.
 */
function hintFor(pw: string, score: number): string {
  if (!pw) return 'Three or four unrelated words make a password that is both easy to remember and hard to guess.';
  if (score >= 4) return '';
  if (score >= 3) return 'One more word would make this very hard to guess.';
  if (score >= 2) return 'Adding a word is worth far more than adding a symbol.';
  return 'Try three or four unrelated words — “tin-roof-lorikeet-tuesday” beats “P@ssw0rd!” and is easier to type.';
}

/* -----------------------------------------------------------------------------
 * The public entry point
 * -------------------------------------------------------------------------- */

export function evaluatePassword(password: string, ctx: PasswordContext): PasswordVerdict {
  const pw = String(password ?? '');
  const minLength = Math.max(ABSOLUTE_MIN_LENGTH, Math.min(MAX_MIN_LENGTH, Number(ctx.minLength) || ABSOLUTE_MIN_LENGTH));
  const reasons: PasswordReason[] = [];
  const messages: string[] = [];

  const add = (reason: PasswordReason, message: string) => { reasons.push(reason); messages.push(message); };

  if (!pw.trim()) {
    add('blank', 'Enter a password.');
  } else {
    if (pw.length < minLength) {
      add('too_short', `Use at least ${minLength} characters — length is what makes a password hard to guess.`);
    }
    if (Buffer.byteLength(pw, 'utf8') > MAX_PASSWORD_BYTES) {
      // Told, not truncated. See MAX_PASSWORD_BYTES.
      add('too_long', `That is longer than ${MAX_PASSWORD_BYTES} characters, which is as much as the password store can hold. Shorten it slightly.`);
    }
    const base = baseWord(pw);
    if (COMMON_PASSWORDS.has(fold(pw)) || COMMON_PASSWORDS.has(pw.toLowerCase()) || (base.length >= 3 && COMMON_PASSWORDS.has(base))) {
      add('common', 'That is one of the passwords attackers try first. Adding numbers or punctuation to it does not help — choose different words.');
    }
    if (isRepeatedUnit(pw)) {
      add('repeat', 'That is the same few characters repeated. Try three or four unrelated words instead.');
    }
    // A run of four or more along a keyboard walk, where the run is most of what
    // was typed. `12345678` is refused; `tin-roof-1234-lorikeet` is not, because
    // the run is a small part of a long password.
    const run = longestWalkRun(pw);
    if (run >= 4 && run >= pw.length * 0.6) {
      add('sequence', 'That runs straight along the keyboard, which is one of the first patterns tried. Try three or four unrelated words instead.');
    }
    const personal = contextWords(ctx.identifiers ?? []);
    if (personal.length && touchesContext(pw, personal)) {
      add('personal', 'Anyone who knows your name or sign-in details would guess that. Choose something unrelated to your account.');
    }
    const org = contextWords([...(ctx.organisation ?? []), 'lgerp', 'council']);
    if (org.length && touchesContext(pw, org)) {
      add('organisation', 'That is built from the council’s own name, which is the first thing anyone attacking this system would try.');
    }
  }

  const ok = reasons.length === 0;
  const score = strengthScore(pw, !ok);
  return {
    ok,
    reasons,
    // The person sees every problem at once. Joining with a space keeps it one
    // paragraph in a form that has room for one line of red text.
    message: ok ? null : messages.join(' '),
    score,
    label: LABELS[score],
    hint: hintFor(pw, score),
  };
}

/** What the sign-in and registration screens are told, so they can state the
 *  rules BEFORE somebody types rather than refusing them afterwards. Contains no
 *  secret — the blocklist SIZE is disclosed, never its contents. */
export function describePolicy(minLength: number) {
  return {
    minLength: Math.max(ABSOLUTE_MIN_LENGTH, Math.min(MAX_MIN_LENGTH, Number(minLength) || ABSOLUTE_MIN_LENGTH)),
    maxLength: MAX_PASSWORD_BYTES,
    commonPasswordsBlocked: COMMON_PASSWORD_COUNT,
    // Stated positively and in the order a person cares about.
    rules: [
      `At least ${Math.max(ABSOLUTE_MIN_LENGTH, Number(minLength) || ABSOLUTE_MIN_LENGTH)} characters — longer is better than more complicated.`,
      'Not one of the passwords attackers try first, and not one of those with numbers added on the end.',
      'Not your name, your sign-in details or the council’s name.',
      'Not a keyboard run or the same characters repeated.',
      'Not a password this account has used before.',
    ],
    // The two things people expect to see and will not, said out loud so nobody
    // files a defect about them.
    notRequired: [
      'No mixture of capitals, digits and symbols is required — a long phrase is stronger than a short jumble.',
      'Passwords do not expire on a timer. Change yours if you think somebody else knows it.',
    ],
  };
}
