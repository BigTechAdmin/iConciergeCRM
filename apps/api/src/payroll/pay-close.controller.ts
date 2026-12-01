import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { PayCloseService } from './pay-close.service';

/** Closing a pay period (M12): the pay calendar, the close workspace,
 *  exceptions, totals, locking, parallel runs, the integration outcome report
 *  and timesheet corrections. Locking, deciding corrections and recording a
 *  parallel run need payroll.approve. */
@PermModule('people')
@Controller('api/payroll')
export class PayCloseController {
  constructor(private readonly svc: PayCloseService) {}

  @Get('calendar') calendar(@Council() c: string, @Query('payGroupId') g?: string) { return this.svc.calendar(c, g); }
  @Post('calendar/generate') @HttpCode(200) @RequirePermission('payroll.approve') generate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.generateCalendar(c, u || null, b || {}); }
  @Post('calendar/lock') @HttpCode(200) @RequirePermission('payroll.approve') lock(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lock(c, u || null, b || {}); }
  @Post('calendar/:id/unlock') @HttpCode(200) @RequirePermission('payroll.approve') unlock(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.unlock(c, u || null, id, b || {}); }
  @Get('close/status') status(@Council() c: string, @Query() q: any) { return this.svc.status(c, q || {}); }
  @Get('close/exceptions') exceptions(@Council() c: string, @Query() q: any) { return this.svc.exceptions(c, q || {}); }
  @Get('close/totals') totals(@Council() c: string, @Query() q: any) { return this.svc.totals(c, q || {}); }
  @Post('close/parallel') @HttpCode(200) @RequirePermission('payroll.approve') parallel(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.parallel(c, u || null, b || {}); }
  @Get('close/parallel') parallelRuns(@Council() c: string) { return this.svc.parallelRuns(c); }
  @Get('close/parallel/:id') parallelRun(@Council() c: string, @Param('id') id: string) { return this.svc.parallelRun(c, id); }
  @Get('reports/workforce-dashboard') dashboard(@Council() c: string, @Query() q: any) { return this.svc.dashboard(c, q || {}); }
  @Get('reports/integration-outcome') outcome(@Council() c: string, @Query() q: any) { return this.svc.outcome(c, q || {}); }
  @Post('timesheet-corrections') @HttpCode(200) requestCorrection(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.requestCorrection(c, u || null, b || {}); }
  @Get('timesheet-corrections') corrections(@Council() c: string, @Query('status') s?: string) { return this.svc.corrections(c, s); }
  @Post('timesheet-corrections/:id/decide') @HttpCode(200) @RequirePermission('payroll.approve') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideCorrection(c, u || null, id, b || {}); }
}
