import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { RecordViewsService } from './record-views.service';

/** "Who viewed this record", on a record's Audit Trail tab: audit.view, the
 *  same permission as the change history beside it. */
@PermModule('audit')
@Controller('api/record-views')
export class RecordViewsController {
  constructor(private readonly views: RecordViewsService) {}
  @Get() forRecord(@Council() c: string, @Query('entity') e: string, @Query('recordId') r: string) { return this.views.forRecord(c, e, r); }
}

/** The cross-record report and its settings, for a privacy officer. */
@PermModule('privacy')
@Controller('api/privacy/record-views')
export class PrivacyRecordViewsController {
  constructor(private readonly views: RecordViewsService) {}
  @Get() report(@Council() c: string, @Query() q: any) { return this.views.report(c, q); }
  @Get('settings') settings(@Council() c: string) { return this.views.settings(c); }
  @RequirePermission('privacy.edit') @Post('settings') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.views.saveSettings(c, u || null, b); }
}
