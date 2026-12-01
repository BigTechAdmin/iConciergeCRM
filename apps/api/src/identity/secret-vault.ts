import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Logger } from '@nestjs/common';

/* =============================================================================
 * Encryption at rest for the handful of values in this database that are
 * credentials rather than data.
 *
 * WHAT IT PROTECTS, AND FROM WHOM
 * -----------------------------------------------------------------------------
 * Five things were stored in clear text: the OIDC client secret, every staff
 * member's TOTP seed (and any half-finished enrolment's), the SMTP password /
 * Microsoft Graph client secret, the AI provider key, and the council's VAPID
 * private key. Anyone holding a database dump held all of them — and since
 * `Backup.bat` writes an unencrypted `pg_dump` into `.\backups` fourteen times
 * over, "anyone holding a dump" now includes anyone who can read a folder, copy
 * a USB stick, or open a backup that was emailed to a consultant.
 *
 * The TOTP seed is the sharpest of the five and worth saying out loud: with it,
 * an attacker generates valid second-factor codes for as long as they like.
 * There is no failed attempt, no lockout, no login event that looks wrong. The
 * second factor simply stops being a second factor, silently, and nothing in the
 * system can tell.
 *
 * The threat model is therefore precisely "the database contents have left the
 * building" — a dump, a backup file, a restored copy, a stolen disk image of the
 * PostgreSQL data directory. It is NOT "an attacker has root on the live server
 * and can read every file": nothing an application can do defends against that,
 * and pretending otherwise is how people end up believing a key in a table is
 * encryption.
 *
 * WHICH IS WHY THE KEY IS NOT IN THE DATABASE
 * -----------------------------------------------------------------------------
 * That single decision is the whole control. A key stored alongside the
 * ciphertext turns this file into an elaborate no-op. So the key lives OUTSIDE
 * the database, in a small file that `pg_dump` cannot see, and a stolen backup
 * is now a file full of AES-GCM ciphertext.
 *
 * WHERE THE KEY COMES FROM — the hard part, and why an env var alone is wrong
 * -----------------------------------------------------------------------------
 * The textbook answer is "an environment variable, set from your secrets
 * manager". This product is a zip that a council extracts to C:\LGERP and starts
 * by double-clicking a .bat file. There is no secrets manager, no orchestrator
 * injecting environment, and — decisively — no operator who is going to invent a
 * 256-bit key and remember where they put it. A design whose fresh-install path
 * requires that produces one of two outcomes: the product does not start, or
 * somebody types `LGERP_SECRET_KEY=password` into a batch file.
 *
 * So the resolution order is:
 *
 *   1. `LGERP_SECRET_KEY` — base64 or hex, 32 bytes. For the deployments that DO
 *      have somewhere to put a secret (multi-instance, a real ops team, a
 *      hardened Windows service). When set, it is the ACTIVE key; any keys in
 *      the keyring file are still kept for DECRYPTION, so this is also how you
 *      hand-rotate.
 *   2. `LGERP_SECRET_KEY_FILE` — an explicit path to the keyring.
 *   3. The platform default, and this is what a council actually gets:
 *        Windows  %PROGRAMDATA%\LGERP\secret-keyring.json   (C:\ProgramData\LGERP)
 *        POSIX    $HOME/.lgerp/secret-keyring.json
 *      created automatically, mode 0600, with a fresh random key, the first time
 *      anything needs one. No prompt, no decision, no failure.
 *
 * `%PROGRAMDATA%` rather than the install folder is deliberate and is the single
 * most important line in this comment. The documented upgrade path is "extract
 * the new zip, run Setup, keep the old folder" — a key inside C:\LGERP would be
 * destroyed by the first upgrade, silently, and the symptom would be email and
 * single sign-on quietly failing a week later. ProgramData survives replacing
 * the program folder, is not in the zip, and is not in a database dump.
 *
 * WHAT HAPPENS WHEN THE KEY IS ABSENT, LOST, OR CHANGED
 * -----------------------------------------------------------------------------
 *   ABSENT (fresh install) — one is generated on first use. The event is logged
 *   at WARN with the file's path and an instruction to back it up, because it is
 *   the one file in this system that a database backup does not contain.
 *
 *   LOST (folder wiped, machine rebuilt, restore onto new hardware without the
 *   keyring) — this must NOT brick the system, and it does not. A value that
 *   cannot be decrypted is reported as UNAVAILABLE, never as garbage and never
 *   as a crash, and each of the five degrades to the state it already has a
 *   design for:
 *      • SMTP / Graph  → "Email isn't set up yet" — re-enter the password.
 *      • OIDC secret   → treated as not configured; PKCE-only registrations
 *                        still work, others report a clear configuration error.
 *      • AI key        → the on-device matcher, which is the existing fallback.
 *      • TOTP seed     → FAILS CLOSED. Verification refuses rather than skipping
 *                        the factor, and the remedy is the administrator reset
 *                        that already exists and is already audited. Treating an
 *                        unreadable seed as "no MFA configured" would be the
 *                        exact silent bypass this file exists to prevent.
 *      • VAPID private → push cannot be signed. The subscriptions bound to the
 *                        lost key were already unusable, so nothing is made
 *                        worse; it is reported rather than regenerated, because
 *                        regenerating deletes every subscription in the LGA.
 *   `GET /api/admin/secrets` names exactly which of the five is in this state,
 *   so "we restored onto a new server" has a two-minute answer instead of a
 *   fortnight of mysteries.
 *
 *   CHANGED (rotation) — the keyring is a LIST. A new key is prepended and
 *   becomes active; the old ones stay for decryption. Every ciphertext names the
 *   key that sealed it, so old and new coexist correctly, and
 *   `POST /api/admin/secrets/rotate` re-seals everything under the new key so the
 *   old one can eventually be dropped. Rotation being possible-but-unused is a
 *   different situation from rotation being impossible, and the second is where
 *   this would otherwise have ended up.
 *
 * THE CRYPTOGRAPHY
 * -----------------------------------------------------------------------------
 * AES-256-GCM — authenticated encryption, from `node:crypto`, no dependency.
 * AEAD rather than raw encryption because the tag is what makes tampering
 * detectable: without it, an attacker with UPDATE on one column could flip bits
 * in a ciphertext and we would decrypt the result and use it.
 *
 * And the additional authenticated data is where the ciphertext is BOUND TO ITS
 * ROW:
 *
 *      AAD = "lgs1|<COUNCIL>|<table>|<column>|<row key>"
 *
 * The AAD is not stored — it is recomputed from where the value was read. So a
 * ciphertext copied out of one row and pasted into another fails tag
 * verification and refuses to decrypt. That closes an attack the encryption
 * alone would leave wide open: an attacker with database write access copying a
 * TOTP seed from an account they control onto the administrator's row, and then
 * signing in as the administrator with their own authenticator app. Same for
 * moving a client secret between councils in a multi-tenant deployment.
 *
 * ENVELOPE FORMAT
 * -----------------------------------------------------------------------------
 *      lgs1.<key id>.<iv>.<ciphertext>.<tag>          (all base64url)
 *
 * Version-prefixed so a future format can be introduced without guessing, and
 * self-describing about which key sealed it. It goes into the existing `text`
 * column, so no value column changes shape.
 * ===========================================================================*/

const log = new Logger('SecretVault');

/** Envelope version prefix. Bump only for a format change, never for a key change. */
const PREFIX = 'lgs1';
const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
/** 96 bits is the IV length AES-GCM is specified and optimised for; anything
 *  else forces the slower generic path and buys nothing. Random per encryption:
 *  a repeated (key, IV) pair in GCM is catastrophic, not merely weak. */
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Raised whenever a stored value cannot be turned back into its plaintext —
 *  wrong key, tampered ciphertext, or a ciphertext that belongs to another row.
 *  A distinct class so callers can tell "the secret is unavailable" (degrade,
 *  report) from "something is broken" (throw). */
export class SecretUnavailableError extends Error {
  constructor(readonly detail: string) {
    super(`This stored secret could not be decrypted (${detail}). It was encrypted with a key this server no longer has, or it has been altered.`);
    this.name = 'SecretUnavailableError';
  }
}

/** Where a secret lives. Every field is part of the AAD, so all four must be
 *  stable for the life of the value — renaming a column means re-sealing it. */
export interface SecretRef {
  council: string;
  table: string;
  column: string;
  /** The primary key of the row, as text. `'1'` for the singleton config rows. */
  rowKey: string;
}

interface KeyEntry {
  id: string;
  key: Buffer;
  createdAt: string;
  /** True for a key supplied through LGERP_SECRET_KEY rather than the file. */
  fromEnv?: boolean;
}

function b64url(b: Buffer): string {
  return b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/**
 * A key's id is derived from the key material, not assigned.
 *
 * That means the same key always produces the same id, so a keyring rebuilt by
 * hand — or the same value re-supplied through the environment after the file
 * was lost — still decrypts everything it sealed. An assigned random id would
 * turn "I still have the key, I just lost the file" into an unrecoverable
 * situation, which is the opposite of the point.
 */
function keyId(key: Buffer): string {
  return createHash('sha256').update('lgerp-secret-key-id').update(key).digest('hex').slice(0, 12);
}

/** Accept base64, base64url or hex — whichever an operator happens to paste. */
function parseKeyMaterial(raw: string): Buffer | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, 'hex');
  try {
    const b = unb64url(s);
    if (b.length === KEY_BYTES) return b;
  } catch { /* fall through */ }
  return null;
}

export class SecretVault {
  private keys: KeyEntry[] = [];
  private loaded = false;
  private keyringPath: string | null = null;
  /** Set when we could not read or create a keyring at all. Everything then
   *  reports "unavailable" rather than silently storing plaintext. */
  private loadError: string | null = null;

  /**
   * `overridePath` exists for one purpose: a test that has to prove a value
   * sealed under one key CANNOT be opened under another needs two vaults in one
   * process. Production never passes it — the resolution order above decides.
   */
  constructor(private readonly overridePath?: string) {}

  private static shared: SecretVault | null = null;
  static instance(): SecretVault {
    if (!SecretVault.shared) SecretVault.shared = new SecretVault();
    return SecretVault.shared;
  }

  // ---- Keyring ---------------------------------------------------------------

  /**
   * Where the keyring file lives when nobody said.
   *
   * The two branches are the two shapes this product actually ships in: a
   * council's Windows machine, and a developer's or a test's Linux container.
   * Both are chosen so the file OUTLIVES the program folder, because losing it
   * on an upgrade is the failure that matters.
   */
  private defaultKeyringPath(): string {
    if (process.platform === 'win32') {
      const base = process.env.PROGRAMDATA || process.env.ALLUSERSPROFILE || process.env.LOCALAPPDATA || process.cwd();
      return join(base, 'LGERP', 'secret-keyring.json');
    }
    const home = process.env.HOME || process.env.XDG_STATE_HOME || process.cwd();
    return join(home, '.lgerp', 'secret-keyring.json');
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    const entries: KeyEntry[] = [];

    // 1. An explicit key in the environment is always the ACTIVE key. A vault
    //    constructed with an explicit keyring path is a test fixture and must
    //    not pick up the ambient environment key, or the test would be comparing
    //    two vaults that share a key.
    const envKey = this.overridePath ? null : parseKeyMaterial(process.env.LGERP_SECRET_KEY || '');
    if (process.env.LGERP_SECRET_KEY && !envKey && !this.overridePath) {
      // Say so loudly. Silently ignoring a malformed key would mean the operator
      // believes they have set one while the file key is quietly in use — and
      // then rotating "the" key would not rotate anything.
      log.error('LGERP_SECRET_KEY is set but is not 32 bytes of base64 or hex, so it has been IGNORED. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"');
    }
    if (envKey) entries.push({ id: keyId(envKey), key: envKey, createdAt: 'environment', fromEnv: true });

    // 2/3. The keyring file — read it, or create it.
    this.keyringPath = this.overridePath || (process.env.LGERP_SECRET_KEY_FILE || '').trim() || this.defaultKeyringPath();
    try {
      if (existsSync(this.keyringPath)) {
        const parsed = JSON.parse(readFileSync(this.keyringPath, 'utf8'));
        for (const k of parsed?.keys ?? []) {
          const material = parseKeyMaterial(k?.key);
          if (!material) continue;
          // De-duplicate: the environment key may also be in the file.
          if (entries.some((e) => e.id === keyId(material))) continue;
          entries.push({ id: keyId(material), key: material, createdAt: String(k?.createdAt ?? '') });
        }
      } else if (!envKey) {
        entries.push(this.writeNewKeyring([]));
      }
    } catch (e: any) {
      /*
       * The keyring could not be read or created where we wanted it.
       *
       * On a locked-down Windows machine %PROGRAMDATA% may not be writable by
       * the account the service runs as, and the wrong answer to that is "no
       * encryption key exists, so nothing can be stored" — which would make
       * saving mail settings, single sign-on or an AI key fail outright on an
       * install that was working five minutes ago. So we fall back to a keyring
       * beside the program, LOUDLY, because that location does not survive the
       * documented upgrade path and somebody has to know.
       */
      const fallback = join(process.cwd(), 'lgerp-secret-keyring.json');
      log.error(`The secret keyring at ${this.keyringPath} could not be used (${e?.message || e}).`);
      try {
        this.keyringPath = fallback;
        if (existsSync(fallback)) {
          const parsed = JSON.parse(readFileSync(fallback, 'utf8'));
          for (const k of parsed?.keys ?? []) {
            const material = parseKeyMaterial(k?.key);
            if (material && !entries.some((en) => en.id === keyId(material))) {
              entries.push({ id: keyId(material), key: material, createdAt: String(k?.createdAt ?? '') });
            }
          }
        } else if (!envKey) {
          entries.push(this.writeNewKeyring([]));
        }
        log.error(`Falling back to ${fallback}. THIS FILE IS INSIDE THE PROGRAM FOLDER and will be lost the next time LGERP is upgraded by extracting a new copy. Set LGERP_SECRET_KEY_FILE to somewhere permanent, or fix permissions on the folder above, and copy this file there first.`);
      } catch (e2: any) {
        this.loadError = e2?.message || String(e2);
        log.error(`The fallback keyring at ${fallback} could not be used either (${this.loadError}). Stored secrets — the mail password, the single sign-on client secret, second-factor seeds — can be neither read nor written until this is fixed. Nothing else is affected.`);
      }
    }

    if (!entries.length && !this.loadError) {
      this.loadError = 'no usable key';
      log.error('No usable encryption key could be loaded, so stored secrets cannot be read or written.');
    }
    this.keys = entries;
  }

  /**
   * Mint a key, prepend it, and write the keyring atomically.
   *
   * Written to a temporary file and renamed, so an interrupted write can never
   * leave a half-written keyring — which would lose every key at once, including
   * the ones still needed to read existing ciphertext.
   */
  private writeNewKeyring(existing: KeyEntry[]): KeyEntry {
    const key = randomBytes(KEY_BYTES);
    const fresh: KeyEntry = { id: keyId(key), key, createdAt: new Date().toISOString() };
    const path = this.keyringPath || this.defaultKeyringPath();
    mkdirSync(dirname(path), { recursive: true });
    const payload = {
      // A note to whoever opens this file next. It is the only place they will
      // find out that copying it is not optional.
      _readme:
        'LGERP encryption keyring. The FIRST key encrypts new values; the rest are kept so older values can still be read. ' +
        'This file is NOT in a database backup. Copy it somewhere safe and separate from your backups — with it, a stolen backup is readable; without it, restoring one loses the mail password, the single sign-on secret and every staff second-factor seed.',
      version: 1,
      keys: [fresh, ...existing].map((k) => ({ id: k.id, createdAt: k.createdAt, key: k.key.toString('base64') })),
    };
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch { /* Windows has no mode bits worth setting here */ }
    renameSync(tmp, path);
    log.warn(
      `A new encryption key was generated for this council's stored secrets and saved to ${path}. ` +
      'BACK THIS FILE UP, and keep it somewhere OTHER than your database backups — it is deliberately not in them. ' +
      'Without it, a restored database cannot decrypt the mail password, the single sign-on client secret, the AI key or any staff second-factor seed.');
    return fresh;
  }

  /** Mint a new active key. Used by the rotation endpoint; the previous keys are
   *  retained so nothing already sealed becomes unreadable at the moment of
   *  rotation — re-sealing happens afterwards, row by row. */
  rotateKey(): { keyId: string; previous: string | null } {
    this.load();
    if (this.keys.some((k) => k.fromEnv)) {
      throw new Error('The active key comes from LGERP_SECRET_KEY, so rotation is the operator\'s: set a new value there (keeping the old one in the keyring file), restart, then re-seal.');
    }
    const previous = this.keys[0]?.id ?? null;
    const fresh = this.writeNewKeyring(this.keys);
    this.keys = [fresh, ...this.keys];
    return { keyId: fresh.id, previous };
  }

  // ---- Seal / open -----------------------------------------------------------

  /** The key new values are sealed with. */
  activeKeyId(): string | null {
    this.load();
    return this.keys[0]?.id ?? null;
  }

  /** Is a stored value already in envelope form? Cheap and total — no crypto. */
  static isSealed(value: unknown): boolean {
    return typeof value === 'string' && value.startsWith(`${PREFIX}.`) && value.split('.').length === 5;
  }

  private aad(ref: SecretRef): Buffer {
    return Buffer.from(
      `${PREFIX}|${String(ref.council || '').toUpperCase()}|${ref.table}|${ref.column}|${ref.rowKey}`,
      'utf8');
  }

  /** Encrypt a plaintext for one specific row + column. */
  seal(plaintext: string, ref: SecretRef): string {
    this.load();
    const active = this.keys[0];
    if (!active) throw new Error(`No encryption key is available (${this.loadError ?? 'unknown reason'}), so this secret cannot be stored.`);
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, active.key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(this.aad(ref));
    const ct = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()]);
    return [PREFIX, active.id, b64url(iv), b64url(ct), b64url(cipher.getAuthTag())].join('.');
  }

  /**
   * Decrypt, or throw SecretUnavailableError.
   *
   * Every failure path throws the same class with a short reason, and none of
   * them ever returns a partial or "best effort" plaintext. A decryption that
   * quietly returned garbage is how a wrong key turns into an SMTP password of
   * random bytes being sent to a mail server, or — far worse — a TOTP seed that
   * silently verifies nothing.
   */
  open(envelope: string, ref: SecretRef): string {
    this.load();
    if (!SecretVault.isSealed(envelope)) {
      throw new SecretUnavailableError('the stored value is not in the encrypted form — it was written directly to the database rather than through the application');
    }
    const [, id, ivPart, ctPart, tagPart] = envelope.split('.');
    const entry = this.keys.find((k) => k.id === id);
    if (!entry) {
      throw new SecretUnavailableError(`it was sealed with key ${id}, which is not in this server's keyring`);
    }
    let iv: Buffer, ct: Buffer, tag: Buffer;
    try {
      iv = unb64url(ivPart); ct = unb64url(ctPart); tag = unb64url(tagPart);
    } catch {
      throw new SecretUnavailableError('the stored value is malformed');
    }
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new SecretUnavailableError('the stored value is malformed');
    }
    try {
      const decipher = createDecipheriv(ALGORITHM, entry.key, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(this.aad(ref));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch {
      // GCM does not distinguish "wrong key" from "tampered" from "wrong row" —
      // all three are simply a tag that does not verify, which is exactly the
      // property we want. The message names all three possibilities rather than
      // guessing between them.
      throw new SecretUnavailableError('the authentication tag does not verify — wrong key, altered value, or a value copied here from another row');
    }
  }

  /** `open` for callers whose right answer is "then there is no secret". */
  tryOpen(envelope: string | null | undefined, ref: SecretRef): string | null {
    if (envelope == null || envelope === '') return null;
    try { return this.open(envelope, ref); } catch { return null; }
  }

  /** Re-seal an existing value under the active key. Used by rotation; the AAD
   *  is unchanged, so this is a key change and nothing else. */
  reseal(envelope: string, ref: SecretRef): string {
    return this.seal(this.open(envelope, ref), ref);
  }

  // ---- Binary: the same vault, for the BYTES of an attachment ----------------
  /*
   * Everything above turns a short STRING into a base64url envelope that fits in
   * a `text` column. An attachment is neither: it is three megabytes of JPEG in
   * a `bytea`, and running it through the text envelope would base64 it — a 33%
   * size increase on the fastest-growing table in the system, paid on every
   * backup and every WAL segment, for no security whatsoever.
   *
   * So blobs get a BINARY envelope, with the same keyring, the same AEAD and the
   * same row-binding AAD, laid out as fixed-width fields and no encoding step:
   *
   *     'LGB1' | ver(1) | key id (12 ASCII hex) | iv (12) | tag (16) | ciphertext
   *      0..3      4          5..16               17..28    29..44      45..
   *
   * 45 bytes of overhead per file, flat, whatever its size — AES-GCM is a stream
   * cipher underneath, so the ciphertext is exactly as long as the plaintext.
   *
   * DOMAIN SEPARATION. The magic is 'LGB1' where the text envelope's prefix is
   * 'lgs1.', and the AAD prefix is 'lgb1' where the text one is 'lgs1'. A blob
   * envelope and a secret envelope therefore can never be substituted for one
   * another even somewhere both would fit: a stored TOTP seed cannot be served
   * as a photograph, and a photograph cannot be presented to the code that reads
   * a seed.
   */

  /** Binary envelope magic. Distinct from the text envelope's prefix on purpose. */
  private static readonly BIN_MAGIC = Buffer.from('LGB1', 'ascii');
  private static readonly BIN_VERSION = 1;
  /** 4 magic + 1 version + 12 key id + 12 IV + 16 tag. */
  static readonly BIN_HEADER_BYTES = 45;

  /**
   * Is this buffer one of our binary envelopes?
   *
   * Deliberately strict, because this predicate is what decides whether a
   * council's existing unencrypted photo is handed back as-is or run through a
   * decipher. It requires the magic, a version we know, a key id that is twelve
   * lowercase hex characters, and enough length to hold the header — so the
   * chance of a real JPEG, PDF or spreadsheet being mistaken for an envelope is
   * not "small": it is a specific 45-byte pattern that no file format begins
   * with. Cheap and total — no crypto, and no key needed.
   */
  static isSealedBinary(buf: unknown): buf is Buffer {
    if (!Buffer.isBuffer(buf) || buf.length < SecretVault.BIN_HEADER_BYTES) return false;
    if (!buf.subarray(0, 4).equals(SecretVault.BIN_MAGIC)) return false;
    if (buf[4] !== SecretVault.BIN_VERSION) return false;
    return /^[0-9a-f]{12}$/.test(buf.subarray(5, 17).toString('ascii'));
  }

  /** The key id a sealed blob names, without decrypting it. For diagnostics, and
   *  for the re-seal sweep, which has to know what is already current. */
  static binaryKeyId(buf: unknown): string | null {
    return SecretVault.isSealedBinary(buf) ? (buf as Buffer).subarray(5, 17).toString('ascii') : null;
  }

  private binAad(ref: SecretRef): Buffer {
    return Buffer.from(
      `lgb1|${String(ref.council || '').toUpperCase()}|${ref.table}|${ref.column}|${ref.rowKey}`,
      'utf8');
  }

  /** Encrypt a blob for one specific row + column. */
  sealBinary(plain: Buffer, ref: SecretRef): Buffer {
    this.load();
    const active = this.keys[0];
    if (!active) {
      // Loud, and it refuses. The alternative — writing the file unencrypted
      // while the setting says encryption is on — is the exact silent failure
      // that makes people believe they have encryption at rest when they do not.
      throw new Error(
        `No encryption key is available (${this.loadError ?? 'unknown reason'}), so this file cannot be stored. ` +
        'Attachment encryption is switched on but the keyring could not be read or created. Fix the keyring (see RUNBOOK section 7.1), ' +
        'or set ATTACHMENT_ENCRYPTION=off — do not leave it in a state where files are written unencrypted while the setting says otherwise.');
    }
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, active.key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(this.binAad(ref));
    const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
    const head = Buffer.alloc(5);
    SecretVault.BIN_MAGIC.copy(head, 0);
    head[4] = SecretVault.BIN_VERSION;
    return Buffer.concat([head, Buffer.from(active.id, 'ascii'), iv, cipher.getAuthTag(), ct]);
  }

  /**
   * Decrypt a blob, or throw SecretUnavailableError.
   *
   * Never returns partial or best-effort bytes. Half a decrypted photograph is
   * not a degraded photograph — it is corruption a council would discover months
   * later, when somebody opened the file.
   */
  openBinary(envelope: Buffer, ref: SecretRef): Buffer {
    this.load();
    if (!SecretVault.isSealedBinary(envelope)) {
      throw new SecretUnavailableError('the stored file is not in the encrypted form');
    }
    const id = envelope.subarray(5, 17).toString('ascii');
    const entry = this.keys.find((k) => k.id === id);
    if (!entry) {
      throw new SecretUnavailableError(`it was sealed with key ${id}, which is not in this server's keyring`);
    }
    const iv = envelope.subarray(17, 29);
    const tag = envelope.subarray(29, 45);
    const ct = envelope.subarray(45);
    try {
      const decipher = createDecipheriv(ALGORITHM, entry.key, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(this.binAad(ref));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]);
    } catch {
      throw new SecretUnavailableError('the authentication tag does not verify — wrong key, altered file, or a file copied here from another record');
    }
  }

  /** For the administration screen and the tests. Never returns key material. */
  status(): { activeKeyId: string | null; keyCount: number; source: string; path: string | null; error: string | null } {
    this.load();
    return {
      activeKeyId: this.keys[0]?.id ?? null,
      keyCount: this.keys.length,
      source: this.keys[0]?.fromEnv ? 'LGERP_SECRET_KEY' : 'keyring file',
      path: this.keys[0]?.fromEnv ? null : this.keyringPath,
      error: this.loadError,
    };
  }
}

/**
 * Constant-time comparison of two secrets, for the rare place that needs to
 * compare a decrypted value with a submitted one. Exported here rather than
 * re-derived at each call site.
 */
export function secretsEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8'), bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** The process-wide vault. */
export const vault = SecretVault.instance();
