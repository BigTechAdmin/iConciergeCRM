import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { LowcodeService } from './lowcode.service';
import { FormInsightService } from './form-insight.service';

/**
 * The STAFF runtime for metadata-driven screens. Unlike the builder API
 * (`/api/meta/screens`, gated by the `lowcode` permission), this serves only
 * PUBLISHED definitions and accepts validated submissions, exactly like the
 * resident portal runtime does for the mobile app. Same metadata, rendered by
 * the web app instead.
 *
 * It used to carry no permission decorator at all, which meant "any request
 * with a live session", including a role holding no permissions whatsoever —
 * and `screens/:key/submit` WRITES a record. `lowcode.run` is the baseline
 * "may use the published low-code runtime", the same gate the published-query
 * runtime uses, so an administrator has one switch for both.
 *
 * Unlike a published QUERY, a screen needs no second, data-dependent check: a
 * submission only ever writes to meta.screen_submission, so it cannot be
 * pointed at another module's data the way a query source can.
 */
@RequirePermission('lowcode.run')
@Controller('api/meta/runtime')
export class LowcodeRuntimeController {
  constructor(private readonly svc: LowcodeService, private readonly insight: FormInsightService) {}

  @Get('screens') screens(@Council() c: string) { return this.svc.publishedList(c); }
  @Get('screens/:key') screen(@Council() c: string, @Param('key') key: string) { return this.svc.published(c, key); }
  @Post('screens/:key/submit') submit(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string, @Body() b: any, @Query('session') session: string, @Req() req: any) {
    return this.svc.submit(c, key, b || {}, { userId: u || null }, { meta: { ip: req?.ip || req?.socket?.remoteAddress || null, ua: req?.headers?.['user-agent'] || null, sessionId: session || null } });
  }
  /* Build 45: what happened on the form (no answers), and a draft saved for later. */
  @Post('screens/:key/events') events(@Council() c: string, @Param('key') key: string, @Body() b: any) { return this.insight.record(c, key, b || {}, 'staff'); }
  @Get('screens/:key/draft') draft(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string) { return this.insight.draft(c, key, { userId: u || null }); }
  @Post('screens/:key/draft') saveDraft(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string, @Body() b: any) { return this.insight.saveDraft(c, key, { userId: u || null }, b || {}); }
  @Post('screens/:key/draft/clear') clearDraft(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string) { return this.insight.clearDraft(c, key, { userId: u || null }); }
}
