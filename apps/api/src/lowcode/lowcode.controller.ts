import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { LowcodeService } from './lowcode.service';
import { FormInsightService } from './form-insight.service';

/**
 * The low-code BUILDER API (administration). Gated by the `lowcode` permission
 * module: GET → lowcode.view, writes → lowcode.edit. Everything here is
 * server-enforced; the runtime never touches these endpoints.
 */
@PermModule('lowcode')
@Controller('api/meta/screens')
export class LowcodeController {
  constructor(private readonly svc: LowcodeService, private readonly insight: FormInsightService) {}
  /* Build 45 (FRM-07): what happens on a form before and after it is sent. Reading needs lowcode.view; moving a submission and setting stages, lowcode.edit. */
  @Get(':key/analytics') analytics(@Council() c: string, @Param('key') key: string, @Query() q: any) { return this.insight.analytics(c, key, q || {}); }
  @Post(':key/processing') processing(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string, @Body() b: any) { return this.insight.saveProcessing(c, u || null, key, b || {}); }
  @Post(':key/submissions/:id/stage') stage(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string, @Param('id') id: string, @Body() b: any) { return this.insight.moveStage(c, u || null, key, id, b || {}); }
  @Get(':key/submissions/:id/history') stageHistory(@Council() c: string, @Param('key') key: string, @Param('id') id: string) { return this.insight.history(c, key, id); }
  @Get(':key/submissions/:id/signatures/:field') signature(@Council() c: string, @Param('key') key: string, @Param('id') id: string, @Param('field') f: string) { return this.insight.signature(c, key, id, f); }

  @Get() list(@Council() c: string) { return this.svc.listScreens(c); }
  @Post('validate') validate(@Council() c: string, @Body() b: any) { return this.svc.validate(c, b); }
  @Get(':key') get(@Council() c: string, @Param('key') key: string) { return this.svc.getScreen(c, key); }
  @Get(':key/history') history(@Council() c: string, @Param('key') key: string) { return this.svc.history(c, key); }
  // What people have actually sent in through this form. Published forms had no
  // read path at all, so a resident's complaint went into the database and
  // stopped there — submitted, acknowledged, and unreachable.
  @Get(':key/submissions') submissions(@Council() c: string, @Param('key') key: string, @Query('limit') limit?: string) {
    return this.svc.submissions(c, key, { limit: limit ? Number(limit) : undefined });
  }
  @Get(':key/preview') preview(@Council() c: string, @Param('key') key: string, @Query('draft') draft?: string) {
    return this.svc.published(c, key, { draft: draft === '1' || draft === 'true' });
  }
  @Post() saveDraft(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveDraft(c, u || null, b); }
  @Post(':key/publish') publish(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string, @Body() b: any) { return this.svc.publish(c, u || null, key, b?.notes); }
  @Post(':key/rollback') rollback(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string, @Body() b: any) { return this.svc.rollback(c, u || null, key, Number(b?.toVersion)); }
  @Post(':key/unpublish') unpublish(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string) { return this.svc.unpublish(c, u || null, key); }
  @Delete(':key') remove(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string) { return this.svc.remove(c, u || null, key); }
}
