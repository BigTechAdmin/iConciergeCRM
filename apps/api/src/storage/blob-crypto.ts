import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { SecretRef, SecretUnavailableError, SecretVault, vault } from '../identity/secret-vault';

/* =============================================================================
 * Encryption at rest for the BYTES of an attachment.
 *
 * WHAT THIS IS FOR, AND WHAT IT IS NOT FOR
 * -----------------------------------------------------------------------------
 * secret-vault.ts already encrypts the handful of stored CREDENTIALS. This is
 * the other, much larger half: the resident's photograph of a pothole, the
 * hirer's certificate of currency, the hardship applicant's Centrelink
 * statement, the incident report attached to a WHS record. Measured in bytes,
 * these ARE the council's personal-data holding — everything else in the
 * database is rows of text next to them.
 *
 * The threat is the same one the secret vault names, and it is worth naming
 * again because it decides every design choice below: THE DATA HAS LEFT THE
 * BUILDING. A `pg_dump` on a USB stick, the `.\backups` folder copied to a
 * consultant's laptop, a disk pulled out of a decommissioned server, a restored
 * copy on somebody's desktop for testing. It is NOT an attacker with the
 * running application's credentials — such an attacker asks the API for the
 * photo and the API decrypts it for them, exactly as it would for staff. No
 * application-level encryption defends against that, and any document that
 * implies otherwise is selling something.
 *
 * WHY THIS IS NOT THEATRE: WHERE THE KEY IS
 * -----------------------------------------------------------------------------
 * A key stored in the same database as the ciphertext makes all of this an
 * elaborate no-op, because a stolen dump then contains both halves. It is not.
 * This uses the SAME keyring the secret vault already uses, and that keyring is
 * a file OUTSIDE the database and outside the program folder:
 *
 *     Windows   %PROGRAMDATA%\LGERP\secret-keyring.json
 *     POSIX     $HOME/.lgerp/secret-keyring.json
 *     or        LGERP_SECRET_KEY / LGERP_SECRET_KEY_FILE
 *
 * `pg_dump` cannot see it, `Backup.bat` does not copy it, and extracting a new
 * LGERP.zip over the old folder does not replace it. So a stolen backup is a
 * file full of AES-256-GCM ciphertext.
 *
 * Be precise about the limit of that, though: the keyring sits on the SAME
 * MACHINE as the database. A stolen *backup file* is defended. A stolen *whole
 * server*, or an image of its system disk, is not — the thief has both halves.
 * That gap is closed by full-disk encryption on the host, which is a council
 * responsibility and is written up in ISO27001.md A.8.24 and RUNBOOK section 8.
 * This is the honest division of labour, not a disclaimer.
 *
 * WHY IT IS OFF BY DEFAULT — the failure mode is worse than the exposure
 * -----------------------------------------------------------------------------
 * Turning this on creates a risk that did not exist before: A COUNCIL THAT LOSES
 * THE KEYRING LOSES EVERY ATTACHMENT, permanently. That is categorically worse
 * than what losing the keyring costs today. The five stored secrets are all
 * RE-ESTABLISHABLE — retype the mail password, re-enrol the second factor. A
 * photograph is not. There is no reset button for data.
 *
 * A product that is extracted from a zip and started by double-clicking a .bat
 * file must not switch that risk on for an unattended upgrade, silently, on
 * behalf of an operator who has never been told the keyring exists. So:
 *
 *     ATTACHMENT_ENCRYPTION=on          in .env, deliberately, once.
 *
 * The setting IS the operator's acknowledgement that they know where the keyring
 * is and have a copy of it. Everything needed to make that a real decision — how
 * to back the key up, how to check it, what to do when it is gone — is in
 * RUNBOOK section 7.1, and the .env.example entry points at it.
 *
 * READS FOLLOW THE BYTES, NOT THE CONFIGURATION
 * -----------------------------------------------------------------------------
 * The same principle attachment-storage.service.ts uses for WHERE bytes live,
 * applied to whether they are encrypted. `openBlob` looks at the buffer: a
 * sealed one is decrypted, a plain one is returned untouched. Consequences,
 * all of them deliberate:
 *
 *   • A council upgrading has terabytes of unencrypted photos and no migration
 *     runs. Nothing is rewritten during the upgrade window, nothing is briefly
 *     unreadable, and a failed upgrade cannot leave a half-converted table.
 *     New uploads are sealed from the moment the setting is on; the history is
 *     converted afterwards, deliberately, by the sweep in
 *     attachment-crypto.service.ts, at whatever pace the council likes.
 *   • Turning the setting back OFF does not brick anything. Already-sealed files
 *     keep opening, because the read path never consulted the setting.
 *   • It is not a one-way door in the sense secret-store.ts is, and that is a
 *     considered difference. There, a strict reader is what stops a stray
 *     `UPDATE` silently reverting a council to plaintext, and the population is
 *     five rows. Here the population is millions of rows that legitimately are
 *     plaintext for as long as the sweep takes, so a strict reader would mean
 *     an outage rather than a safeguard.
 *
 * FAILING LOUDLY
 * -----------------------------------------------------------------------------
 * A file that is sealed and cannot be opened is never handed back as garbage,
 * never silently skipped, and never rendered as a broken image. It raises
 * AttachmentUnreadableError, which carries the key id it was sealed with and
 * tells the operator what to do about it. Losing a key must look like losing a
 * key, on the first file, not like "some photos don't load".
 * ===========================================================================*/

const log = new Logger('AttachmentCrypto');

/** Where a blob lives. Identical in shape to SecretRef so one vault serves both;
 *  `table`/`column` are STABLE IDENTITIES that form part of the AAD, so renaming
 *  either in the database means re-sealing, not editing this string. */
export type BlobRef = SecretRef;

/**
 * A stored file exists but cannot be decrypted.
 *
 * 503 rather than 500 on purpose: nothing is broken about the request, the
 * server is missing something it needs, and the condition is fixed by an
 * operator restoring a file rather than by a developer. The message is written
 * for the person who will read it in a support ticket — it says the file is not
 * lost, the key is, which is the difference between a recoverable morning and a
 * council concluding their photographs are gone.
 */
export class AttachmentUnreadableError extends ServiceUnavailableException {
  constructor(readonly detail: string, readonly keyIdWanted: string | null) {
    super(
      'This file is encrypted and could not be opened: ' + detail + '. ' +
      'The file itself is intact — the encryption key this server is using cannot open it. ' +
      'Restore the iConciergeCRM keyring file (secret-keyring.json, kept outside the database backup — see RUNBOOK section 7.1) ' +
      'and restart iConciergeCRM. Do not re-upload or delete anything until then.');
    this.name = 'AttachmentUnreadableError';
  }
}

/** True when new writes should be sealed. Read live rather than cached at
 *  construction so the administration sweep and the tests see a change without
 *  a restart; it is a string compare against an AES pass over megabytes. */
export function blobEncryptionOn(): boolean {
  const v = String(process.env.ATTACHMENT_ENCRYPTION ?? '').trim().toLowerCase();
  return v === 'on' || v === 'true' || v === '1' || v === 'yes';
}

/** Is this buffer already sealed? Exposed for the sweep and for tests that must
 *  assert on what is actually in the column. */
export function isSealedBlob(buf: unknown): boolean {
  return SecretVault.isSealedBinary(buf);
}

/** The key id a sealed blob names, or null if it is not sealed. */
export function sealedBlobKeyId(buf: unknown): string | null {
  return SecretVault.binaryKeyId(buf);
}

/**
 * Seal bytes for storage, if encryption is on.
 *
 * Returns the buffer UNCHANGED when the setting is off, so every call site can
 * be written the same way whether or not a council has enabled this, and there
 * is no second code path to keep in step.
 */
export function sealBlob(buf: Buffer | null | undefined, ref: BlobRef): Buffer | null {
  if (buf == null) return null;
  if (!blobEncryptionOn()) return buf;
  // Already sealed — re-sealing would nest one envelope inside another, and the
  // outer one would open to bytes that look like a file and are not. Cheap
  // guard against a caller that seals twice.
  if (SecretVault.isSealedBinary(buf)) return buf;
  return vault.sealBinary(buf, ref);
}

/**
 * Open bytes read back from storage.
 *
 * Follows the BUFFER, not the setting: an unsealed buffer is returned as-is
 * (that is every file a council uploaded before switching this on), and a sealed
 * one is decrypted or raises.
 */
export function openBlob(buf: Buffer | null | undefined, ref: BlobRef): Buffer | null {
  if (buf == null) return null;
  if (!SecretVault.isSealedBinary(buf)) return buf;
  try {
    return vault.openBinary(buf, ref);
  } catch (e: any) {
    const wanted = SecretVault.binaryKeyId(buf);
    const detail = e instanceof SecretUnavailableError ? e.detail : (e?.message || String(e));
    // The log line carries the row, which the HTTP response deliberately does
    // not: whoever is diagnosing this needs to know it is every file and not
    // one, and the fastest way to see that is a repeating log line.
    log.error(`${ref.table}.${ref.column} row ${ref.rowKey}: ${detail}. ` +
      `Key ${wanted ?? 'unknown'} is not in this server's keyring (${vault.status().path ?? 'LGERP_SECRET_KEY'}).`);
    throw new AttachmentUnreadableError(detail, wanted);
  }
}

/** `openBlob` for the one caller whose right answer is "then show no picture" —
 *  the resident list thumbnail, where raising would take down a whole screen
 *  because one card's small copy cannot be opened. The full-size photo behind
 *  the card still raises, so the failure is reported rather than hidden. */
export function tryOpenBlob(buf: Buffer | null | undefined, ref: BlobRef): Buffer | null {
  if (buf == null) return null;
  if (!SecretVault.isSealedBinary(buf)) return buf;
  try {
    return vault.openBinary(buf, ref);
  } catch {
    log.error(`${ref.table}.${ref.column} row ${ref.rowKey}: the stored thumbnail could not be decrypted with this server's keyring. ` +
      'The list will fall back to the full-size photo, which will report the same problem.');
    return null;
  }
}
