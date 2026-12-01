import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, RequirePermission } from '../auth/auth.decorators';
import { ReportScheduleService } from './report-schedule.service';

/** Scheduled reports (BR-22; migration 0409). Setting one up needs lowcode.run,
 *  the permission to run lists at all; each recipient then receives the list
 *  only if their own permissions let them run it. */
@RequirePermission('lowcode.run')
@Controller('api/reports/schedules')
export class ReportScheduleController {
  constructor(private readonly svc: ReportScheduleService) {}
  @Get() list(@Council() c: string, @CurrentUser() u: any) { return this.svc.list(c, u); }
  @Get('recipients') recipients(@Council() c: string) { return this.svc.recipients(c); }
  @Post() save(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.save(c, u, b || {}); }
  @Post(':id/pause') pause(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.setPaused(c, u, id, true); }
  @Post(':id/resume') resume(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.setPaused(c, u, id, false); }
  @RequirePermission('exports.approve') @Post(':id/approve') approve(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.approve(c, u, id); }
  @Post(':id/run') run(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.runNow(c, u, id); }
  @Get(':id/file') file(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.preview(c, u, id); }
  @Get(':id/runs') runs(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.runs(c, u, id); }
  @Delete(':id') remove(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.remove(c, u, id); }
}
