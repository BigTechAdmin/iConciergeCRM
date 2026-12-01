import { Body, Controller, Get, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, RequirePermission } from '../auth/auth.decorators';
import { AttachmentRelocationService } from './attachment-relocation.service';
import { AttachmentConsistencyService } from './attachment-consistency.service';
import { AttachmentStorageService } from './attachment-storage.service';

/**
 * The administration endpoints for attachment storage.
 *
 * There is no staff SCREEN for these yet, exactly as there is none for the
 * attachment encryption sweep they sit beside — the runbook names the endpoints
 * and an operator calls them. Both belong on one Administration → Attachment
 * storage page when it is built; until then, nothing in the product should
 * point a person at a screen that does not exist.
 *
 * The sibling of the attachment ENCRYPTION endpoints (auth/secrets.controller.ts)
 * and shaped the same way, because the two operations have the same shape: a
 * status page that answers "where do we actually stand", and a bounded button
 * you press until it says zero.
 *
 * `GET  storage`         where every stored file is right now, per table.
 * `POST relocate`        move one bounded batch, either direction.
 * `GET  storage/check`   the last consistency check, without re-running it.
 * `POST storage/check`   run one now.
 *
 * Gated on `admin.users`, the same permission as the encryption sweep. It is the
 * same class of operation on the same data — somebody who can move a council's
 * entire document history between stores can do everything the encryption sweep
 * can do — and inventing a second permission for it would only mean a council
 * discovering, mid-incident, that the person on call had one and not the other.
 */
@Controller('api/admin/attachments')
export class AttachmentStorageController {
  constructor(
    private readonly relocation: AttachmentRelocationService,
    private readonly consistency: AttachmentConsistencyService,
    private readonly storage: AttachmentStorageService,
  ) {}

  @Get('storage') @RequirePermission('admin.users')
  async storageStatus(@Council() c: string) {
    const [status, probe, last] = await Promise.all([
      this.relocation.status(c),
      this.storage.probe(),
      this.consistency.lastCheck(c),
    ]);
    return { ...status, reachable: probe.ok, probe, lastCheck: last };
  }

  /**
   * Move a batch.
   *
   * `limit` is capped rather than trusted, for the reason the encryption sweep
   * gives: a caller asking for a million would hold one HTTP request open across
   * the whole move, and the first timeout or closed laptop lid would look
   * exactly like a failure while the work carried on underneath. Small batches,
   * repeated, are visible and stoppable — and every batch leaves every file
   * readable, so stopping is free.
   */
  @Post('relocate') @RequirePermission('admin.users')
  relocate(@Council() c: string, @CurrentUser() u: any, @Body() b: any) {
    return this.relocation.relocate(c, u?.id ?? null, {
      direction: b?.direction === 'database' ? 'database' : 'external',
      limit: Number(b?.limit ?? 200),
    });
  }

  @Get('storage/check') @RequirePermission('admin.users')
  lastCheck(@Council() c: string) {
    return this.consistency.lastCheck(c);
  }

  @Post('storage/check') @RequirePermission('admin.users')
  runCheck(@Council() c: string, @Body() b: any) {
    return this.consistency.check(c, {
      limit: Number(b?.limit ?? 500),
      orphans: b?.orphans !== false,
    });
  }
}
