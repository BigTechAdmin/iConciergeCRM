import { Body, Controller, Get, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { Public } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { PortalAuthGuard } from './portal.guard';
import { PortalUser } from './portal.decorators';
import { PortalService } from './portal.service';
import { FormInsightService } from '../lowcode/form-insight.service';

/** Council forms in the app (build 45, FRM-07): a resident's own draft saved for later, and what
 *  happened on the form, reported without any answer in it. Behind the Council forms switch. */
@Public()
@UseGuards(PortalAuthGuard)
@Controller('api/portal/forms')
export class PortalFormsController {
  constructor(private readonly insight: FormInsightService, private readonly portal: PortalService) {}
  private me(u: any): string { if (!u?.customerId) throw new NotFoundException('Sign in first.'); return u.customerId; }
  private on(c: string) { return this.portal.assertResidentModule(c, 'council_forms', 'Council forms'); }
  @Get(':key/draft') draft(@Council() c: string, @PortalUser() u: any, @Param('key') key: string) { const me = this.me(u); return this.on(c).then(() => this.insight.draft(c, key, { customerId: me })); }
  @RateLimit({ limit: 60, windowMs: 60_000, scope: 'user' }) @Post(':key/draft') saveDraft(@Council() c: string, @PortalUser() u: any, @Param('key') key: string, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.insight.saveDraft(c, key, { customerId: me }, b || {})); }
  @RateLimit({ limit: 60, windowMs: 60_000, scope: 'user' }) @Post(':key/draft/clear') clearDraft(@Council() c: string, @PortalUser() u: any, @Param('key') key: string) { const me = this.me(u); return this.on(c).then(() => this.insight.clearDraft(c, key, { customerId: me })); }
  @RateLimit({ limit: 240, windowMs: 60_000, scope: 'user' }) @Post(':key/events') events(@Council() c: string, @PortalUser() u: any, @Param('key') key: string, @Body() b: any) { this.me(u); return this.on(c).then(() => this.insight.record(c, key, b || {}, 'app')); }
}
