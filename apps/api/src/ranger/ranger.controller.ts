import { Body, Controller, Delete, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { RangerService } from './ranger.service';
import { VolunteersService } from './volunteers.service';
import { RangerFieldService } from './ranger-field.service';

/** Ranger services (WP13.13 to WP13.21; migration 0412), under the orders
 *  module switch because a ranger's inspections and cases are the start of the
 *  same enforcement path an order is the end of. Raising a penalty notice also
 *  needs infringements.edit; putting work on the rates needs orders.work, the
 *  same delegation as charging it to the person; a volunteer's medical
 *  information needs orders.volunteer_medical. */
@PermModule('orders')
@Controller('api/ranger')
export class RangerController {
  constructor(private readonly svc: RangerService, private readonly field: RangerFieldService) {}
  private who(me: any) { return me?.displayName || me?.username || null; }

  /* In the field (WP13.22): one call each, safe to queue without coverage. */
  @Get('field/offences') fieldOffences(@Council() c: string) { return this.field.offences(c); }
  @Post('field/notice') @RequirePermission('infringements.edit')
  fieldNotice(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) { return this.field.notice(c, u, this.who(me), b || {}); }
  @Post('field/report') fieldReport(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.field.report(c, u, b || {}); }

  @Get('premises') premises(@Council() c: string) { return this.svc.premises(c); }
  @Post('premises') savePremises(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePremises(c, u, b || {}); }

  @Get('inspections') inspections(@Council() c: string, @Query() q: any) { return this.svc.inspections(c, q || {}); }
  @Post('inspections') schedule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.schedule(c, u, b || {}); }
  @Post('firebreaks/program') program(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.firebreakProgram(c, u, b || {}); }
  @Get('inspections/:id') inspection(@Council() c: string, @Param('id') id: string) { return this.svc.inspection(c, id); }
  @Post('inspections/:id/result') record(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.record(c, u, id, b || {}); }
  @Get('inspections/:id/notice') @Header('Content-Type', 'text/html; charset=utf-8') notice(@Council() c: string, @Param('id') id: string) { return this.svc.firebreakNotice(c, id); }
  @Post('inspections/:id/infringement') @RequirePermission('infringements.edit')
  inspectionInfringement(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.raiseInfringement(c, u, this.who(me), 'inspection', id, b || {});
  }

  @Get('cases') cases(@Council() c: string, @Query() q: any) { return this.svc.cases(c, q || {}); }
  @Post('cases') openCase(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.openCase(c, u, b || {}); }
  @Get('deadlines') deadlines(@Council() c: string, @Query() q: any) { return this.svc.deadlines(c, q || {}); }
  @Get('cases/:id') getCase(@Council() c: string, @Param('id') id: string) { return this.svc.getCase(c, id); }
  @Post('cases/:id/update') updateCase(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.updateCase(c, u, id, b || {}); }
  @Post('cases/:id/notes') note(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addCaseNote(c, u, id, b || {}); }
  @Post('cases/:id/inspections') caseInspection(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.caseInspection(c, u, id, b || {}); }
  @Post('cases/:id/infringement') @RequirePermission('infringements.edit')
  caseInfringement(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.raiseInfringement(c, u, this.who(me), 'case', id, b || {});
  }

  @Post('order-work/:id/rates') @RequirePermission('orders.work')
  workToRates(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.workToRates(c, u, this.who(me), id, b || {});
  }
}

@PermModule('orders')
@Controller('api/ranger/volunteers')
export class VolunteersController {
  constructor(private readonly svc: VolunteersService) {}
  @Get() list(@Council() c: string, @Query() q: any) { return this.svc.list(c, q || {}); }
  @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u, b || {}); }
  @Get('brigades') brigades(@Council() c: string) { return this.svc.brigades(c); }
  @Get('expiring') expiring(@Council() c: string, @Query() q: any) { return this.svc.expiring(c, q || {}); }
  @Get(':id') get(@Council() c: string, @CurrentUser() me: any, @Param('id') id: string) { return this.svc.get(c, me, id); }
  @Post(':id/medical') medical(@Council() c: string, @CurrentUser() me: any, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveMedical(c, me, u, id, b || {}); }
  @Post(':id/credentials') addCredential(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addCredential(c, u, id, b || {}); }
  @Delete('credentials/:credentialId') removeCredential(@Council() c: string, @ActingUser() u: string | null, @Param('credentialId') id: string) { return this.svc.removeCredential(c, u, id); }
}
