import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Param, Post, Put, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, hasPermission } from '../auth/auth.decorators';
import { CmLiveService } from './cm-live.service';
import { EdrmsDropWriterService } from './drop-writer.service';

/* =============================================================================
 * THE LIVE CONTENT MANAGER CONNECTOR API (CRM-11).
 *
 *   GET    /api/edrms/cm                       settings, mappings, counts
 *   PUT    /api/edrms/cm/config                save the connection
 *   PUT    /api/edrms/cm/mappings/:kind        save where a kind of item goes
 *   DELETE /api/edrms/cm/mappings/:kind        remove it
 *   POST   /api/edrms/cm/test                  try the connection
 *   POST   /api/edrms/cm/run                   send what is waiting, now
 *   POST   /api/edrms/cm/enqueue               queue documents described earlier
 *   GET    /api/edrms/cm/queue                 the work list and the last calls
 *   POST   /api/edrms/cm/requeue               try failed documents again
 *   GET    /api/edrms/cm/related               Content Manager records for an item
 *   GET    /api/edrms/cm/records/:uri/document open one
 *
 * The same permission rule as the drop folder's API, for the same reasons
 * (edrms.controller.ts): reads on disposal.view or admin.config, anything that
 * changes something on admin.config AND migration.run. The two related
 * documents routes are for anybody who may see the customer, property, request
 * or complaint, filtered by Content Manager security level in the service.
 * ===========================================================================*/
@Controller('api/edrms/cm')
export class CmController {
  constructor(private readonly cm: CmLiveService, private readonly writer: EdrmsDropWriterService) {}

  private requireRead(user: any): void {
    const perms: string[] = user?.permissions || [];
    if (perms.includes('*') || hasPermission(perms, 'disposal.view') || hasPermission(perms, 'admin.config')) return;
    throw new ForbiddenException('You don\'t have permission to see the Content Manager connector (disposal.view or admin.config required).');
  }

  private requireWrite(user: any): void {
    const perms: string[] = user?.permissions || [];
    if (perms.includes('*')) return;
    const missing = ['admin.config', 'migration.run'].filter((p) => !hasPermission(perms, p));
    if (missing.length) {
      throw new ForbiddenException(`This needs the ${missing.join(' and ')} permission${missing.length === 1 ? '' : 's'}: the connector sends the council's documents into Content Manager unattended, and passes custody of them.`);
    }
  }

  @Get()
  status(@Council() c: string, @CurrentUser() u: any) { this.requireRead(u); return this.cm.getConfig(c); }

  @Put('config')
  save(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) { this.requireWrite(u); return this.cm.saveConfig(c, b || {}, uid); }

  @Put('mappings/:kind')
  saveMapping(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('kind') kind: string, @Body() b: any) {
    this.requireWrite(u); return this.cm.saveMapping(c, kind, b || {}, uid);
  }

  @Delete('mappings/:kind')
  deleteMapping(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('kind') kind: string) {
    this.requireWrite(u); return this.cm.deleteMapping(c, kind, uid);
  }

  @Post('test')
  test(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null) { this.requireWrite(u); return this.cm.test(c, uid); }

  @Post('run')
  run(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    this.requireWrite(u); return this.cm.runPass(c, { userId: uid, limit: Number(b?.limit) || null });
  }

  /** The documents described before the connector was on. The drop folder's own
   *  backlog fill, which both routes share: one queue. */
  @Post('enqueue')
  enqueue(@Council() c: string, @CurrentUser() u: any, @Body() b: any) {
    this.requireWrite(u);
    return this.writer.enqueueBacklog(c, { registers: b?.registers, from: b?.from, to: b?.to, limit: Number(b?.limit) || undefined });
  }

  @Get('queue')
  queue(@Council() c: string, @CurrentUser() u: any) { this.requireRead(u); return this.cm.queue(c); }

  @Post('requeue')
  requeue(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    this.requireWrite(u); return this.cm.requeue(c, Array.isArray(b?.ids) ? b.ids : [], uid);
  }

  @Get('related')
  related(@Council() c: string, @CurrentUser() u: any, @Query('kind') kind: string, @Query('id') id: string, @Query('q') q?: string) {
    return this.cm.related(c, u, String(kind || ''), String(id || ''), q);
  }

  @Get('records/:uri/document')
  async document(@Council() c: string, @CurrentUser() u: any, @Param('uri') uri: string, @Query('kind') kind: string, @Res() res: Response) {
    if (!/^\d{1,19}$/.test(String(uri))) throw new BadRequestException('That is not a Content Manager record.');
    const d = await this.cm.document(c, u, String(kind || ''), String(uri));
    res.setHeader('Content-Type', /^[\w.+-]+\/[\w.+-]+$/.test(d.contentType) ? d.contentType : 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${d.fileName.replace(/["\r\n\\]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.end(d.bytes);
  }
}
