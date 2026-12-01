import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { PropertyInfoService } from './property-info.service';

/* =============================================================================
 * Staff routes for build 21b, each under the module it belongs to:
 *   Certificates          certificate and map extract orders   (property)
 *   Streets               street numbering requests            (property)
 *   Privacy & Erasure     information access (GIPA)            (privacy)
 * The fees and periods are one settings table, changed and confirmed under
 * admin.config.
 * ===========================================================================*/
@Controller('api/certificate-orders')
@PermModule('property')
export class CertificateOrdersController {
  constructor(private readonly svc: PropertyInfoService) {}
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('rules') rules(@Council() c: string) { return this.svc.rules(c); }
  @RequirePermission('admin.config') @Put('rules/:code') saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveRule(c, u || null, code, b); }
  @RequirePermission('admin.config') @Post('rules/:code/confirm') confirmRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmRule(c, u || null, code); }
  @Get('types') types(@Council() c: string) { return this.svc.orderTypes(c); }
  @RequirePermission('admin.config') @Put('types/:code') saveType(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveOrderType(c, u || null, code, b); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listOrders(c, status); }
  @RequirePermission('property.edit') @Post() place(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.placeOrder(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getOrder(c, id); }
  @RequirePermission('property.edit') @Post(':id/issue') issue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.issueOrder(c, u || null, id, b); }
  @RequirePermission('property.edit') @Post(':id/sent') sent(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.markSent(c, u || null, id, b); }
  @RequirePermission('property.edit') @Post(':id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancelOrder(c, u || null, id, b); }
}

@Controller('api/address-requests')
@PermModule('property')
export class AddressRequestsController {
  constructor(private readonly svc: PropertyInfoService) {}
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listAddress(c, status); }
  @RequirePermission('property.edit') @Post() lodge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lodgeAddress(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getAddress(c, id); }
  @RequirePermission('property.edit') @Post(':id/allocate') allocate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.allocateAddress(c, u || null, id, b); }
  @RequirePermission('property.edit') @Post(':id/refuse') refuse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.refuseAddress(c, u || null, id, b); }
  @RequirePermission('property.edit') @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawAddress(c, u || null, id); }
}

@Controller('api/gipa')
@PermModule('privacy')
export class GipaController {
  constructor(private readonly svc: PropertyInfoService) {}
  @Get('disclosure-log') disclosureLog(@Council() c: string) { return this.svc.disclosureLog(c); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listGipa(c, status); }
  @Post() lodge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lodgeGipa(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getGipa(c, id); }
  @Post(':id/review') review(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.askForReview(c, u || null, id, b); }
  @Post(':id/consult') consult(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.consultGipa(c, u || null, id); }
  @Post(':id/extend') extend(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.extendGipa(c, u || null, id, b); }
  @RequirePermission('privacy.assess') @Post(':id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideGipa(c, u || null, id, b); }
  @RequirePermission('privacy.assess') @Post(':id/invalid') invalid(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.invalidGipa(c, u || null, id, b); }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawGipa(c, u || null, id); }
}
