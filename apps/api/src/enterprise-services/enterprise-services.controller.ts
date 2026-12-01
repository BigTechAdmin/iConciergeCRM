import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { EnterpriseServicesService } from './enterprise-services.service';

/* =============================================================================
 * COUNCIL ENTERPRISE SERVICES, STAFF ROUTES (build 20b). Part of Utilities,
 * Registry & Enterprises: view to read; edit to schedule and work ship calls,
 * record landings and departures, and take radio bookings; register to
 * approve or decline a radio script; config for the rates.
 * ===========================================================================*/
@Controller('api/enterprise-services')
@PermModule('councilsvc')
export class EnterpriseServicesController {
  constructor(private readonly svc: EnterpriseServicesService) {}
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('rates') rates(@Council() c: string) { return this.svc.rates(c); }
  @RequirePermission('councilsvc.config') @Put('rates/:code') saveRate(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveRate(c, u || null, code, b); }
  @RequirePermission('councilsvc.config') @Post('rates/:code/confirm') confirmRate(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmRate(c, u || null, code); }
  @Get('calls') calls(@Council() c: string) { return this.svc.listCalls(c); }
  @Get('calls/:id') call(@Council() c: string, @Param('id') id: string) { return this.svc.getCall(c, id); }
  @Post('calls') schedule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.scheduleCall(c, u || null, b); }
  @Post('calls/:id/consignments') consign(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addConsignment(c, u || null, id, b); }
  @Post('consignments/:id/status') consignStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setConsignment(c, u || null, id, b); }
  @Post('calls/:id/status') callStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setCallStatus(c, u || null, id, b); }
  @Post('calls/:id/complete') complete(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.completeCall(c, u || null, id); }
  @Get('movements') movements(@Council() c: string) { return this.svc.listMovements(c); }
  @Get('movements/:id') movement(@Council() c: string, @Param('id') id: string) { return this.svc.getMovement(c, id); }
  @Post('movements') land(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.recordLanding(c, u || null, b); }
  @Post('movements/:id/depart') depart(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.recordDeparture(c, u || null, id, b); }
  @Get('radio/schedule') schedule2(@Council() c: string, @Query('day') day?: string) { return this.svc.schedule(c, day || ''); }
  @Post('radio/quote') quote(@Council() c: string, @Body() b: any) { return this.svc.quoteBooking(c, b); }
  @Get('radio') bookings(@Council() c: string, @Query('status') status?: string) { return this.svc.listBookings(c, status); }
  @Get('radio/:id') booking(@Council() c: string, @Param('id') id: string) { return this.svc.getBooking(c, id); }
  @Post('radio') book(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.requestBooking(c, u || null, b); }
  @RequirePermission('councilsvc.register') @Post('radio/:id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideBooking(c, u || null, id, b); }
  @Post('radio/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancelBooking(c, u || null, id, b); }
}
