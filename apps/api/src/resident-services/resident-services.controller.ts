import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { ResidentServicesService } from './resident-services.service';

/* =============================================================================
 * Staff routes for build 21d, each under the module it belongs to:
 *   Animals   changes of owner, address and microchip from the app  (animals)
 *   Waste     assisted (carry-out) bin services                      (waste)
 * ===========================================================================*/
const ANIMAL_RULES = ['animal_permit_renew_days'];
const BIN_RULES = ['assisted_bin_review_months'];

@Controller('api/animal-requests')
@PermModule('animals')
export class AnimalRequestsController {
  constructor(private readonly svc: ResidentServicesService) {}
  @Get('rules') rules(@Council() c: string) { return this.svc.rules(c, ANIMAL_RULES); }
  @RequirePermission('animals.config') @Put('rules/:code') saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveRule(c, u || null, ANIMAL_RULES, code, b); }
  @RequirePermission('animals.config') @Post('rules/:code/confirm') confirmRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmRule(c, u || null, ANIMAL_RULES, code); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listRequests(c, status); }
  @Post('animals/:id') lodge(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.lodgeRequest(c, u || null, id, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getRequest(c, id); }
  @Post(':id/complete') complete(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.completeRequest(c, u || null, id, b); }
  @Post(':id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.declineRequest(c, u || null, id, b); }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawRequest(c, u || null, id); }
}

@Controller('api/assisted-bins')
@PermModule('waste')
export class AssistedBinsController {
  constructor(private readonly svc: ResidentServicesService) {}
  @Get('rules') rules(@Council() c: string) { return this.svc.rules(c, BIN_RULES); }
  @RequirePermission('admin.config') @Put('rules/:code') saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveRule(c, u || null, BIN_RULES, code, b); }
  @RequirePermission('admin.config') @Post('rules/:code/confirm') confirmRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmRule(c, u || null, BIN_RULES, code); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listAssisted(c, status); }
  @Post() request(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.requestAssisted(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getAssisted(c, id); }
  @Post(':id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideAssisted(c, u || null, id, b); }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawAssisted(c, u || null, id); }
}
