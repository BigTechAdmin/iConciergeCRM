import { Body, Controller, Get, Header, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { RecoveryService } from './recovery.service';
import { ExitExportService } from './exit-export.service';
import { AvailabilityService } from './availability.service';
import { ResponseTimesService } from './response-times.service';

/**
 * Administration, System Health: restore tests (WF-H3, WP18.04, WP18.11) and
 * the exit export (WP18.05, WP18.12, BR-E07).
 *
 * Restore tests are read with admin.health, like the rest of System Health,
 * and recording one by hand is the same permission: it is the IT contact who
 * did the test. The exit export writes every record the council holds to a
 * folder on the server, so it is admin.config.
 */
@Controller('api/ops')
export class RecoveryController {
  constructor(private readonly recovery: RecoveryService, private readonly exits: ExitExportService, private readonly avail: AvailabilityService,
    private readonly times: ResponseTimesService) {}

  /* Response times by the month (WF-H4, BR-E10). */
  @Get('response-times') @RequirePermission('admin.health')
  responseTimes(@Council() c: string, @Query('month') month?: string) { return this.times.report(c, month); }
  @Get('response-times/months') @RequirePermission('admin.health')
  responseTimeMonths(@Council() c: string) { return this.times.months(c); }
  @Get('response-times/report') @RequirePermission('admin.health')
  async responseTimeReport(@Council() c: string, @Query('month') month: string | undefined, @Res() res: Response) {
    const r = await this.times.reportText(c, month);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${r.name}"`);
    res.send(r.body);
  }

  @Get('restore-tests') @RequirePermission('admin.health')
  restoreTests(@Council() c: string) { return this.recovery.list(c); }

  @Post('restore-tests') @RequirePermission('admin.health')
  recordRestoreTest(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.recovery.recordManual(c, u || null, b); }

  @Get('exit-exports') @RequirePermission('admin.config')
  exitExports(@Council() c: string) { return this.exits.list(c); }

  @Post('exit-exports') @RequirePermission('admin.config')
  startExitExport(@Council() c: string, @ActingUser() u: string | null) { return this.exits.start(c, u || null); }

  // ---- WF-H1: availability, and the planned maintenance it excludes ----
  @Get('availability') @RequirePermission('admin.health')
  availability(@Council() c: string) { return this.avail.report(c); }

  @Get('maintenance-windows') @RequirePermission('admin.health')
  windows(@Council() c: string) { return this.avail.windows(c); }

  @Post('maintenance-windows') @RequirePermission('admin.health')
  addWindow(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.avail.addWindow(c, u || null, b); }

  // ---- WF-H2, BR-E12: incidents against their targets, and the root cause report ----
  @Get('incidents') @RequirePermission('admin.health')
  incidents(@Council() c: string) { return this.avail.incidents(c); }

  @Post('incidents') @RequirePermission('admin.health')
  openIncident(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.avail.openIncident(c, u || null, b); }

  @Patch('incidents/:id') @RequirePermission('admin.health')
  updateIncident(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.avail.updateIncident(c, u || null, id, b); }

  @Get('incidents/:id/report') @RequirePermission('admin.health') @Header('Content-Type', 'text/plain; charset=utf-8')
  rca(@Council() c: string, @Param('id') id: string) { return this.avail.rcaReport(c, id); }
}
