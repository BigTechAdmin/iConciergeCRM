import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { SlaService } from './sla.service';

/**
 * Service levels on business hours (CRM-03). Reading a request's service level
 * and the report needs requests.view. The calendar, the policies and the
 * escalation rules are council-wide configuration and need requests.admin, the
 * same tier as the request-type catalogue they sit beside.
 */
@PermModule('requests')
@Controller('api/sr/sla')
export class SlaController {
  constructor(private readonly sla: SlaService) {}

  @Get('config') config(@Council() c: string) { return this.sla.config(c); }
  @Get('preview') preview(@Council() c: string, @Query() q: any) { return this.sla.preview(c, q); }
  @Get('report') report(@Council() c: string, @Query() q: any) { return this.sla.report(c, q); }
  @Get('requests/:id') forRequest(@Council() c: string, @Param('id') id: string) { return this.sla.forRequest(c, id); }

  @RequirePermission('requests.admin') @Post('calendars') saveCalendar(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.sla.saveCalendar(c, u || null, b); }
  @RequirePermission('requests.admin') @Post('calendars/:id/closures') addClosure(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.sla.addClosure(c, u || null, id, b); }
  @RequirePermission('requests.admin') @Delete('closures/:id') deleteClosure(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.sla.deleteClosure(c, u || null, id); }
  @RequirePermission('requests.admin') @Post('policies') savePolicy(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.sla.savePolicy(c, u || null, b); }
  @RequirePermission('requests.admin') @Delete('policies/:id') deletePolicy(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.sla.deletePolicy(c, u || null, id); }
  @RequirePermission('requests.admin') @Post('settings') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.sla.saveSettings(c, u || null, b); }
  @RequirePermission('requests.admin') @Post('rules') saveRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.sla.saveRule(c, u || null, b); }
  @RequirePermission('requests.admin') @Delete('rules/:id') deleteRule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.sla.deleteRule(c, u || null, id); }
  @RequirePermission('requests.admin') @Post('statuses/:id/stops-clock') stopsClock(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.sla.setStopsClock(c, u || null, id, b?.stopsClock === true); }
  @RequirePermission('requests.admin') @Post('sweep') sweep(@Council() c: string) { return this.sla.sweep(c); }
}
