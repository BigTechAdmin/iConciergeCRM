import { Body, Controller, ForbiddenException, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Council } from '../../common/council.decorator';
import { ActingUser } from '../../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission, hasPermission } from '../../auth/auth.decorators';
import { RecordsExportService } from './records-export.service';

/* =============================================================================
 * The EDRMS export API.
 *
 *   GET  /api/records/export/destinations   the folders an administrator declared
 *   GET  /api/records/export/registers      what there is to export, by register
 *   POST /api/records/export/preview        counts, gigabytes, destination — writes NOTHING
 *   POST /api/records/export/runs           start one; returns at once
 *   GET  /api/records/export/runs           every export in every destination
 *   GET  /api/records/export/runs/:id       progress (safe to poll)
 *   POST /api/records/export/runs/:id/resume
 *   GET  /api/records/export/runs/:id/failures   the rows that need a person, as CSV
 *   GET  /api/records/export/runs/:id/manifest
 *
 * No request is held open for the duration of an export. The browser starts one,
 * gets an id and polls; closing the tab does nothing, because the work is a row
 * in `platform.job` drained by the same worker that sends email and runs
 * erasures, and it resumes by itself if the process dies mid-way.
 *
 * -----------------------------------------------------------------------------
 * THE PERMISSION, AND WHY IT IS TWO OF THEM
 * -----------------------------------------------------------------------------
 * The obvious answer is `migration.run`: it is the cutover permission, the
 * document IMPORT is gated on it, and an export is that import reversed. It is
 * necessary and it is not sufficient, for a reason worth writing down.
 *
 * `migration.run` was already found once in this codebase to be a skeleton key —
 * the staff sign-in loader let one CSV line naming "System Administrator" mint an
 * administrator, which is why LoaderDefinition.permission exists and why the
 * migration controller checks a SECOND permission for that dataset. This route
 * is the same shape of problem pointed outwards: it takes every document the
 * council holds — hardship applications, HR files, resident photographs,
 * Centrelink statements — DECRYPTS them, and writes them into a folder on a
 * server. It is, in one call, a bypass of every per-record permission in the
 * product and of attachment encryption at rest.
 *
 * So it asks for `migration.run` AND `admin.config`. The second one is not
 * decoration:
 *
 *   • A destination only EXISTS because somebody edited the environment file and
 *     restarted the API. `admin.config` is the permission that already names
 *     "this person is trusted with the shape of the machine", and the export's
 *     whole safety argument rests on the machine's configuration rather than on
 *     anything a caller sends.
 *   • It means a cutover officer — the person a council genuinely gives
 *     `migration.run` to for a fortnight, to load their registers — cannot on
 *     their own make a decrypted copy of the entire corpus. Loading data in is
 *     not the same authority as taking all of it out.
 *
 * Both are held by the Administrator role today, so nothing that could be done
 * before becomes impossible; what changes is that the pair has to be granted
 * deliberately. Every route below is gated, READS INCLUDED — the destination
 * list describes the server's folders, the failure list names documents, and the
 * manifest counts a council's holdings.
 * ===========================================================================*/
@PermModule('finance')
@Controller('api/records/export')
export class RecordsExportController {
  constructor(private readonly svc: RecordsExportService) {}

  /** The second half of the permission pair. Declared as a method rather than a
   *  decorator because `@RequirePermission` takes one permission; making it take
   *  two would change a decorator forty other controllers rely on. */
  private requireConfig(user: any): void {
    const perms: string[] = user?.permissions || [];
    if (perms.includes('*') || hasPermission(perms, 'admin.config')) return;
    throw new ForbiddenException(
      'Exporting the council\'s documents also needs the admin.config permission. An export writes a DECRYPTED copy of every document '
      + 'the council holds into a folder on the server, which is a bypass of both per-record permissions and encryption at rest — so it '
      + 'asks for the permission that already means "trusted with the configuration of this machine", as well as migration.run.');
  }

  @RequirePermission('migration.run')
  @Get('destinations') destinations(@CurrentUser() u: any) {
    this.requireConfig(u);
    return this.svc.destinations();
  }

  @RequirePermission('migration.run')
  @Get('registers') registers(@Council() c: string, @CurrentUser() u: any) {
    this.requireConfig(u);
    return this.svc.registers(c);
  }

  /** The dry run. Writes nothing — not a folder, not a state file. */
  @RequirePermission('migration.run')
  @Post('preview') preview(@Council() c: string, @CurrentUser() u: any, @Body() b: any) {
    this.requireConfig(u);
    return this.svc.preview(c, b || {});
  }

  @RequirePermission('migration.run')
  @Post('runs') start(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    this.requireConfig(u);
    return this.svc.start(c, uid || null, b || {});
  }

  @RequirePermission('migration.run')
  @Get('runs') list(@CurrentUser() u: any) {
    this.requireConfig(u);
    return this.svc.list();
  }

  @RequirePermission('migration.run')
  @Get('runs/:id') progress(@CurrentUser() u: any, @Param('id') id: string) {
    this.requireConfig(u);
    return this.svc.progress(id);
  }

  @RequirePermission('migration.run')
  @Post('runs/:id/resume') resume(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    this.requireConfig(u);
    return this.svc.resume(c, uid || null, id);
  }

  /** The failure list as a file, the same way the importer hands one back: the
   *  rows a person has to look at, separated from the ones that are fine. */
  @RequirePermission('migration.run')
  @Get('runs/:id/failures')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  failures(@CurrentUser() u: any, @Param('id') id: string) {
    this.requireConfig(u);
    return this.svc.failures(id);
  }

  @RequirePermission('migration.run')
  @Get('runs/:id/manifest') manifest(@CurrentUser() u: any, @Param('id') id: string, @Query('_') _unused?: string) {
    this.requireConfig(u);
    return this.svc.manifest(id);
  }
}
