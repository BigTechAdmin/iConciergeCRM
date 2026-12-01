import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { hasPermission } from '../auth/auth.decorators';
import { WorksScheduleService } from './works-schedule.service';

/* =============================================================================
 * Works scheduling and the field map (build 23), under Job Costing.
 *   Scheduling (jobs.edit): crews, the board, scheduling and moving visits.
 *   My Jobs (jobs.view): an officer's own and their crew's visits, moved
 *   through the day by them; a supervisor (jobs.edit) can move any.
 * ===========================================================================*/
@Controller('api/jobs/schedule')
@PermModule('jobs')
export class WorksScheduleController {
  constructor(private readonly svc: WorksScheduleService) {}
  @Get('users') users(@Council() c: string) { return this.svc.users(c); }
  @Get('crews') crews(@Council() c: string) { return this.svc.crews(c); }
  @RequirePermission('jobs.config') @Post('crews') saveCrew(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCrew(c, u || null, b); }
  @Get('board') board(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.board(c, from, to); }
  @Get('unscheduled') unscheduled(@Council() c: string) { return this.svc.unscheduled(c); }
  @Get('day-map') dayMap(@Council() c: string, @Query('date') date?: string) { return this.svc.dayMap(c, date); }
  @Get('my') my(@Council() c: string, @ActingUser() u: string | null, @Query('date') date?: string) { return this.svc.my(c, u!, date); }
  @Post('visits') schedule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.schedule(c, u || null, b); }
  @Get('visits/:id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getVisit(c, id); }
  @Post('visits/:id') reschedule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.reschedule(c, u || null, id, b); }
  @Post('visits/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancel(c, u || null, id, b); }
  @RequirePermission('jobs.view') @Post('visits/:id/status') status(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.status(c, u || null, id, b, hasPermission(me?.permissions, 'jobs.edit'));
  }
}
