import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { MotorVehiclesService } from './motor-vehicles.service';

/* =============================================================================
 * THE MOTOR VEHICLE REGISTRY, STAFF ROUTES (build 18a). Part of Utilities,
 * Registry & Enterprises: view to read; edit to add vehicles, record
 * inspections, register, transfer and cancel; config for fees and rules and
 * the plate stock.
 * ===========================================================================*/
@Controller('api/motor-vehicles')
@PermModule('councilsvc')
export class MotorVehiclesController {
  constructor(private readonly svc: MotorVehiclesService) {}
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('due') due(@Council() c: string, @Query('days') days?: string) { return this.svc.dueForRenewal(c, Number(days) || 30); }
  @Get('fees') fees(@Council() c: string) { return this.svc.fees(c); }
  @RequirePermission('councilsvc.config') @Put('fees/:code') saveFee(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveFee(c, u || null, code, b); }
  @RequirePermission('councilsvc.config') @Post('fees/:code/confirm') confirmFee(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmFee(c, u || null, code); }
  @Get('plates') plates(@Council() c: string, @Query('status') status?: string) { return this.svc.plates(c, status); }
  @RequirePermission('councilsvc.config') @Post('plates') addPlates(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.addPlates(c, u || null, b); }
  @Post('registrations/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancelRegistration(c, u || null, id, b); }
  @Post('expire') expire(@Council() c: string, @ActingUser() u: string | null) { return this.svc.expireLapsed(c, u || null); }
  @Get('vehicles') vehicles(@Council() c: string, @Query('status') status?: string) { return this.svc.listVehicles(c, { status }); }
  @Get('vehicles/:id') vehicle(@Council() c: string, @Param('id') id: string) { return this.svc.getVehicle(c, id); }
  @Get('vehicles/:id/quote') quote(@Council() c: string, @Param('id') id: string, @Query('term') term?: string) { return this.svc.quote(c, id, Number(term) || 12); }
  @Post('vehicles') create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createVehicle(c, u || null, b); }
  @Post('vehicles/:id/inspections') inspect(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.recordInspection(c, u || null, id, b); }
  @Post('vehicles/:id/register') register(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.register(c, u || null, id, b); }
  @Post('vehicles/:id/transfer') transfer(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.transfer(c, u || null, id, b); }
}
