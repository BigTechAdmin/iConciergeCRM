import { Body, Controller, Get, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, RequirePermission } from './auth.decorators';
import { TenantService } from '../database/tenant.service';
import { secrets } from '../identity/secret-store';
import { AttachmentCryptoService } from '../storage/attachment-crypto.service';

/**
 * Administration → the encryption of stored secrets.
 *
 * TWO ROUTES, AND EACH ANSWERS A QUESTION SOMEBODY WILL ACTUALLY ASK.
 *
 * `GET /api/admin/secrets` is the screen somebody opens the morning after
 * restoring a backup onto a new machine. Encryption at rest turns "the database
 * has everything" into "the database has everything except the five things that
 * need the key file", and without this route the discovery of that is a
 * fortnight of unrelated-looking faults: email stops sending, single sign-on
 * fails at the token endpoint, the AI intake quietly falls back to keyword
 * matching, push goes silent, and somebody's authenticator refuses. All five
 * have the same cause and the same two-minute fix. This says so on one page,
 * naming each of the five and whether this server can read it.
 *
 * `POST /api/admin/secrets/rotate` exists so that key rotation is POSSIBLE
 * rather than theoretical. The realistic trigger is "the key file was on a
 * laptop that was stolen", and the answer to that must not be "there is no way
 * to change the key without hand-editing rows". It mints a new key, keeps the
 * old one for reading, and re-seals every stored secret under the new one.
 *
 * Neither route ever returns a plaintext, and neither returns key material — the
 * status carries a 12-hex FINGERPRINT of the active key, which is enough to
 * answer "is this the same key as that server's?" and useless for anything else.
 *
 * Gated on `admin.users`, which is the permission that already governs who may
 * reset somebody's password and their second factor — the same blast radius.
 */
@Controller('api/admin/secrets')
export class SecretsAdminController {
  constructor(private readonly tenant: TenantService) {}

  @Get() @RequirePermission('admin.users')
  status(@Council() c: string) {
    return secrets.health(this.tenant, c);
  }

  /**
   * Rotate the encryption key.
   *
   * Deliberately requires `{ confirm: 'ROTATE' }` in the body. It is not
   * destructive — the old key stays in the keyring, so nothing becomes
   * unreadable — but it rewrites every protected value in the database and it is
   * the kind of button that gets pressed while somebody is looking for the
   * status page. A word to type is the cheapest way to make sure the person
   * meant it.
   */
  @Post('rotate') @RequirePermission('admin.users')
  async rotate(@Council() c: string, @CurrentUser() u: any, @Body() b: any) {
    if (b?.confirm !== 'ROTATE') {
      return { ok: false, message: 'To rotate the encryption key, send { "confirm": "ROTATE" }. The previous key is kept so nothing already stored becomes unreadable.' };
    }
    const r = await secrets.rotate(this.tenant, c);
    return {
      ok: true,
      ...r,
      message: `${r.resealed} stored secret(s) re-encrypted under key ${r.keyId}` +
        (r.failed ? `; ${r.failed} could not be read and were left alone — see the status page.` : '.') +
        ' Back up the keyring file again — it has changed, and the database backup does not contain it.' +
        ' Attachments are NOT re-keyed by this: the old key is kept, so every encrypted photograph and document still opens,' +
        ' and re-sealing them under the new key is POST /api/admin/attachments/encrypt, run until it reports nothing left.' +
        ' Keep the old key in the keyring until it does.',
      by: u?.username ?? null,
    };
  }
}

/**
 * Administration → encryption at rest for ATTACHMENT BYTES.
 *
 * Separate from the secrets controller above because it answers a different
 * question about a different population. Up there it is five credentials,
 * re-sealed in one transaction, and the whole operation is instant. Down here it
 * is every photograph, certificate and HR document the council holds — and the
 * honest shape of that is a status page plus a sweep you run until it says
 * zero, not a button that claims to have finished.
 *
 * `GET /api/admin/attachments/encryption` is the page somebody opens to answer
 * three questions that are otherwise unanswerable: is encryption actually ON,
 * how much of what we already had is converted, and is anything sealed under a
 * key this server no longer has. The last one is the difference between "we can
 * still fix this" and "we found out six months later".
 *
 * `POST /api/admin/attachments/encrypt` converts one bounded batch and reports
 * how many are left. Bounded and repeatable rather than "start a background job"
 * on purpose: a council on a single Windows box should never be in the position
 * of having started something enormous that they cannot see, cannot stop, and
 * which is competing with the working day for the same disk.
 *
 * Gated on `admin.users`, the same permission as the secrets page — it is the
 * same key and the same blast radius.
 */
@Controller('api/admin/attachments')
export class AttachmentEncryptionController {
  constructor(private readonly crypto: AttachmentCryptoService) {}

  @Get('encryption') @RequirePermission('admin.users')
  status(@Council() c: string) {
    return this.crypto.status(c);
  }

  /**
   * Convert a batch. `limit` is capped rather than trusted: a caller asking for
   * a million would hold one HTTP request open across the whole conversion, and
   * the first timeout or closed laptop lid would look exactly like a failure
   * while the work carried on. Small batches, repeated, are visible and stoppable.
   */
  @Post('encrypt') @RequirePermission('admin.users')
  encrypt(@Council() c: string, @CurrentUser() u: any, @Body() b: any) {
    const limit = Math.min(Math.max(Number(b?.limit ?? 200) || 200, 1), 2000);
    return this.crypto.sweep(c, u?.id ?? null, limit);
  }
}
