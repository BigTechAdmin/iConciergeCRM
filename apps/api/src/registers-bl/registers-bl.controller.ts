import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { RegistersBlService } from './registers-bl.service';

/* =============================================================================
 * BUSINESS NAMES AND LIQUOR LICENCES, STAFF ROUTES (build 19a). Part of
 * Utilities, Registry & Enterprises: view to read; edit to apply, renew,
 * change holder or nominee, add conditions and record inspections; register to
 * decide a name, cancel it, or suspend or cancel a licence; config for fees.
 * ===========================================================================*/
@Controller('api/business-names')
@PermModule('councilsvc')
export class BusinessNamesController {
  constructor(private readonly svc: RegistersBlService) {}
  @Get('available') available(@Council() c: string, @Query('name') name: string) { return this.svc.nameAvailable(c, name); }
  @Get('fees') fees(@Council() c: string) { return this.svc.fees(c); }
  @RequirePermission('councilsvc.config') @Put('fees/:code') saveFee(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveFee(c, u || null, code, b); }
  @RequirePermission('councilsvc.config') @Post('fees/:code/confirm') confirmFee(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmFee(c, u || null, code); }
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Post('run') run(@Council() c: string, @ActingUser() u: string | null) { return this.svc.runLapses(c, u || null); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listNames(c, status); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getName(c, id); }
  @Post() apply(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.applyName(c, u || null, b); }
  @RequirePermission('councilsvc.register') @Post(':id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideName(c, u || null, id, b); }
  @Post(':id/renew') renew(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.renewName(c, u || null, id, b); }
  @Post(':id/holder') holder(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.changeHolder(c, u || null, id, b); }
  @RequirePermission('councilsvc.register') @Post(':id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancelName(c, u || null, id, b); }
}

@Controller('api/liquor-licences')
@PermModule('councilsvc')
export class LiquorLicencesController {
  constructor(private readonly svc: RegistersBlService) {}
  @Get() list(@Council() c: string) { return this.svc.listLicences(c); }
  @Post('conditions/:id/remove') removeCondition(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.removeCondition(c, u || null, id, b); }
  @Post('inspections/:id/rectified') rectified(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.rectified(c, u || null, id, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getLicence(c, id); }
  @Post() issue(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.issueLicence(c, u || null, b); }
  @Post(':id/renew') renew(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.renewLicence(c, u || null, id); }
  @Post(':id/nominee') nominee(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.changeNominee(c, u || null, id, b); }
  @Post(':id/conditions') condition(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addCondition(c, u || null, id, b); }
  @Post(':id/inspections') inspect(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.inspect(c, u || null, id, b); }
  @RequirePermission('councilsvc.register') @Post(':id/status') status(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setLicenceStatus(c, u || null, id, b); }
}
