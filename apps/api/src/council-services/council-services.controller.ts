import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { CouncilServicesService } from './council-services.service';

/* =============================================================================
 * COUNCIL SERVICES, the staff side (14 November 2026, Changes for Claude v4).
 *
 * Reads need councilsvc.view and writes councilsvc.edit (derived by
 * @PermModule). Three acts are not simply bigger writes and have their own:
 *   councilsvc.config  the service types: adding, editing, confirming, and
 *                      loading a council's pack (the SHAPE of the catalogue,
 *                      and the figures it charges)
 *   councilsvc.bill    raising a fee and running a billing run, which move
 *                      money onto customers' accounts
 * ===========================================================================*/
@PermModule('councilsvc')
@Controller('api/council-services')
export class CouncilServicesController {
  constructor(private readonly svc: CouncilServicesService) {}

  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('types') types(@Council() c: string, @Query('active') active?: string) { return this.svc.listTypes(c, { activeOnly: active === '1' }); }
  @RequirePermission('councilsvc.config') @Post('types') createType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, { ...b, id: undefined }); }
  @RequirePermission('councilsvc.config') @Put('types/:id') updateType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveType(c, u || null, { ...b, id }); }
  @RequirePermission('councilsvc.config') @Post('types/:id/confirm') confirmType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.confirmType(c, u || null, id); }
  @Get('groups') groups() { return this.svc.groups(); }
  @Get('packs') packs(@Council() c: string) { return this.svc.listPacks(c); }
  @RequirePermission('councilsvc.config') @Post('packs/:code/load') loadPack(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.loadPack(c, u || null, code); }

  @Get('records') records(@Council() c: string, @Query('typeId') typeId?: string, @Query('status') status?: string, @Query('q') q?: string, @Query('customerId') customerId?: string, @Query('group') group?: string) {
    return this.svc.listRecords(c, { typeId, status, search: q, customerId, group });
  }
  @Get('due') due(@Council() c: string, @Query('days') days?: string) { return this.svc.dueForRenewal(c, Number(days) || 30); }
  @Get('runs') runs(@Council() c: string) { return this.svc.runs(c); }
  @Get('records/:id') record(@Council() c: string, @Param('id') id: string) { return this.svc.getRecord(c, id); }
  @Post('records') create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createRecord(c, u || null, b); }
  @Post('records/:id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decide(c, u || null, id, b); }
  @Post('records/:id/status') status(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setStatus(c, u || null, id, b); }
  @Post('records/:id/renew') renew(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.renew(c, u || null, id); }
  @Post('records/:id/readings') reading(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addReading(c, u || null, id, b); }
  @RequirePermission('councilsvc.bill') @Post('records/:id/fee') fee(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.raiseFee(c, u || null, id); }
  @Post('runs/preview') preview(@Council() c: string, @Body() b: any) { return this.svc.previewRun(c, b); }
  @RequirePermission('councilsvc.bill') @Post('runs') run(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.run(c, u || null, b); }
}
