import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { NotificationsService } from './notifications.service';

/**
 * Staff-facing notifications API. Gated `@PermModule('notifications')`: reads
 * need notifications.view, writes need notifications.edit, and SENDING needs
 * its own `notifications.send` — composing a notice and broadcasting it to
 * every resident in the council are not the same act, and plenty of councils
 * will want the second to sit with fewer people than the first.
 *
 * ---- AND ONE THING `notifications.view` DOES NOT OPEN ----------------------
 *
 * The WORDING of a notice whose raising module marked it as carrying personal
 * circumstances. Every module's messages sit in this one register, so a notice
 * that says why a rates hardship application was refused is readable here by
 * whoever holds `notifications.view` — a population that overlaps the one
 * `rates.hardship_read` was created for hardly at all. The three routes that can
 * return a body therefore carry the signed-in user down to the service: the
 * register, the message, and the COUNT beside the register, which shares the
 * register's predicate and would otherwise answer the same question a digit at a
 * time. See notifications/message-sensitivity.ts.
 */
@PermModule('notifications')
@Controller('api/notifications')
export class NotificationsController {
  constructor(private readonly svc: NotificationsService) {}

  // ---- catalogue -------------------------------------------------------------
  @Get('categories') categories(@Council() c: string, @Query('activeOnly') a?: string) {
    return this.svc.categories(c, { activeOnly: a === '1' || a === 'true' });
  }
  @RequirePermission('notifications.admin') @Post('categories') saveCategory(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveCategory(c, u || null, b);
  }
  @RequirePermission('notifications.admin') @Delete('categories/:id') deleteCategory(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.deleteCategory(c, u || null, id);
  }
  @RequirePermission('notifications.admin') @Post('topics') saveTopic(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveTopic(c, u || null, b);
  }
  @RequirePermission('notifications.admin') @Delete('topics/:id') deleteTopic(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.deleteTopic(c, u || null, id);
  }

  // ---- who is listening ------------------------------------------------------
  @Get('subscribers') subscribers(@Council() c: string) { return this.svc.subscriberCounts(c); }

  // ---- composing and sending -------------------------------------------------
  @Get('messages') messages(@Council() c: string, @CurrentUser() user: any, @Query('status') status?: string, @Query('categoryId') categoryId?: string, @Query('q') q?: string) {
    return this.svc.messages(c, { status, categoryId, q }, user);
  }
  /* How many messages the same filters really match. The register above returns
     300 and the grid filters THOSE in the browser, and most of that 300 is
     machine traffic (a request changing status, a bin day moved by a public
     holiday) rather than anything an officer composed, so what they came here to
     find can sit just past the edge with nothing saying so. Separate endpoint,
     called once per screen open; see common/register-cap.ts.
     DECLARED BEFORE 'messages/:id', which would otherwise take "count" for a
     message id and answer with a 404 about a notification nobody asked for. */
  @Get('messages/count') messagesCount(@Council() c: string, @CurrentUser() user: any, @Query('status') status?: string, @Query('categoryId') categoryId?: string, @Query('q') q?: string) {
    return this.svc.messagesCount(c, { status, categoryId, q }, user);
  }
  @Get('messages/:id') message(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string) { return this.svc.message(c, id, user); }
  /* ONE PAGE of the deliveries for a notice, filtered and searched in the
     database. This is the screen a council opens when a notice turns out to have
     been wrong, and on a council-wide send it is one row per resident per channel
     — tens of thousands of them. It used to return the first 1,000 and the drawer
     split and totalled THOSE in the browser, so "how many people did we text
     this to?" was answered from a page. Paged rather than capped because the
     question is usually about one named resident, which no amount of honesty
     about a cap can answer; see common/register-cap.ts.
     Both this and the tally below are scoped to the one message id, and the
     tally shares the list's predicate rather than keeping a second copy. */
  @Get('messages/:id/recipients') recipients(
    @Council() c: string, @Param('id') id: string,
    @Query('channel') channel?: string, @Query('status') status?: string, @Query('q') q?: string,
    @Query('limit') limit?: string, @Query('offset') offset?: string,
  ) {
    return this.svc.recipients(c, id, { channel, status, q, limit: Number(limit) || undefined, offset: Number(offset) || undefined });
  }
  /* What happened to EVERY delivery the filters match, per channel, counted in
     the database. These are the figures a council quotes, and every one of them
     used to be a `filter().length` over the capped page. Its own endpoint, called
     when the drawer opens and when a filter changes, so paging through a send
     does not re-count it on each click. */
  @Get('messages/:id/recipients/count') recipientsCount(
    @Council() c: string, @Param('id') id: string,
    @Query('channel') channel?: string, @Query('status') status?: string, @Query('q') q?: string,
  ) {
    return this.svc.recipientsTally(c, id, { channel, status, q });
  }
  @Post('messages') saveMessage(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveMessage(c, u || null, b);
  }
  @Delete('messages/:id') deleteMessage(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.deleteMessage(c, u || null, id);
  }
  // Sending is separately permissioned, and irreversible — hence the audience
  // preview beside it, so the number of people is known before the button.
  @Post('audience-preview') audiencePreview(@Council() c: string, @Body() b: any) { return this.svc.audiencePreview(c, b || {}); }
  @RequirePermission('notifications.send') @Post('messages/:id/send') send(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.sendMessage(c, u || null, id);
  }
}
