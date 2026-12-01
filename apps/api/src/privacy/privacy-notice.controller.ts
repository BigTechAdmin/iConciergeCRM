import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { PrivacyNoticeService } from './privacy-notice.service';

/** The collection notices residents read (CRM-12). Reading needs Privacy;
 *  writing needs privacy.edit (the module's write tier). */
@PermModule('privacy')
@Controller('api/privacy/notices')
export class PrivacyNoticeController {
  constructor(private readonly svc: PrivacyNoticeService) {}
  @Get() list(@Council() c: string) { return this.svc.list(c); }
  @Post(':context') save(@Council() c: string, @ActingUser() u: string | null, @Param('context') ctx: string, @Body() b: any) { return this.svc.save(c, u || null, ctx, b?.body ?? null); }
}
