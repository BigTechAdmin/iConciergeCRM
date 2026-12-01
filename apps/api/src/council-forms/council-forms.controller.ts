import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { CouncilFormsService, RULES } from './council-forms.service';

/* =============================================================================
 * Staff routes for build 24, each under the module that owns its subject:
 *   Privacy & Erasure    personal information requests        (privacy)
 *   Pool & Fire Safety   more time, or a stay of a notice      (poolfire)
 *   Permits & Approvals  final inspections and certificates    (permits)
 *   Rates                rating category, voluntary rebates    (rates)
 *   Waste                bins for a property                   (waste)
 *   Job Costing          nature strip mowing help              (jobs)
 * ===========================================================================*/
@Controller('api/personal-info')
@PermModule('privacy')
export class PersonalInfoController {
  constructor(private readonly svc: CouncilFormsService) {}
  @Get('rules') rules(@Council() c: string) { return this.svc.rules(c, RULES.privacy); }
  @RequirePermission('admin.config') @Put('rules/:code') saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveRule(c, u || null, RULES.privacy, code, b); }
  @RequirePermission('admin.config') @Post('rules/:code/confirm') confirmRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmRule(c, u || null, RULES.privacy, code); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listPersonalInfo(c, status); }
  @Post() lodge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lodgePersonalInfo(c, u || null, b); }
  @RequirePermission('privacy.assess') @Post('customers/:id/suppression') suppression(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setSuppression(c, u || null, id, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getPersonalInfo(c, id); }
  @Get(':id/inventory') inventory(@Council() c: string, @Param('id') id: string) { return this.svc.personalInfoInventory(c, id); }
  @Post(':id/customer') link(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.linkPersonalInfoCustomer(c, u || null, id, b); }
  @Post(':id/start') start(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.startPersonalInfo(c, u || null, id); }
  @RequirePermission('privacy.assess') @Post(':id/complete') complete(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.completePersonalInfo(c, u || null, id, b); }
  @RequirePermission('privacy.assess') @Post(':id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.declinePersonalInfo(c, u || null, id, b); }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawPersonalInfo(c, u || null, id); }
}

@Controller('api/fire-time')
@PermModule('poolfire')
export class FireTimeController {
  constructor(private readonly svc: CouncilFormsService) {}
  @Get('rules') rules(@Council() c: string) { return this.svc.rules(c, RULES.fire); }
  @RequirePermission('poolfire.config') @Put('rules/:code') saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveRule(c, u || null, RULES.fire, code, b); }
  @RequirePermission('poolfire.config') @Post('rules/:code/confirm') confirmRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmRule(c, u || null, RULES.fire, code); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listFireTime(c, status); }
  @Post() lodge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lodgeFireTime(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getFireTime(c, id); }
  @Post(':id/grant') grant(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.grantFireTime(c, u || null, id, b); }
  @Post(':id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.declineFireTime(c, u || null, id, b); }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawFireTime(c, u || null, id); }
}

@Controller('api/permit-inspections')
@PermModule('permits')
export class PermitInspectionsController {
  constructor(private readonly svc: CouncilFormsService) {}
  @Get() list(@Council() c: string, @Query('state') state?: string) { return this.svc.listInspections(c, state); }
  @Post('permits/:id') ask(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.askInspection(c, u || null, id, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getInspection(c, id); }
  @Get(':id/certificate') certificate(@Council() c: string, @Param('id') id: string) { return this.svc.certificate(c, id); }
  @Post(':id/book') book(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.bookInspection(c, u || null, id, b); }
  @Post(':id/result') result(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.recordInspection(c, u || null, id, b); }
}

@Controller('api/rating-category-apps')
@PermModule('rates')
export class RatingCategoryController {
  constructor(private readonly svc: CouncilFormsService) {}
  @Get('rules') rules(@Council() c: string) { return this.svc.rules(c, RULES.rates); }
  @RequirePermission('rates.config') @Put('rules/:code') saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveRule(c, u || null, RULES.rates, code, b); }
  @RequirePermission('rates.config') @Post('rules/:code/confirm') confirmRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmRule(c, u || null, RULES.rates, code); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listCategoryApps(c, status); }
  @Post() lodge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lodgeCategoryApp(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getCategoryApp(c, id); }
  @Post(':id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideCategoryApp(c, u || null, id, b); }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawCategoryApp(c, u || null, id); }
}

@Controller('api/rebate-apps')
@PermModule('rates')
export class RebateAppsController {
  constructor(private readonly svc: CouncilFormsService) {}
  @Get('rebates') rebates(@Council() c: string) { return this.svc.voluntaryRebates(c); }
  @RequirePermission('rates.config') @Post('rebates/:id') offer(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.offerRebate(c, u || null, id, b); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listRebateApps(c, status); }
  @Post() lodge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lodgeRebateApp(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getRebateApp(c, id); }
  @RequirePermission('rates.hardship') @Post(':id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideRebateApp(c, u || null, id, b); }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawRebateApp(c, u || null, id); }
}

@Controller('api/bin-requests')
@PermModule('waste')
export class BinRequestsController {
  constructor(private readonly svc: CouncilFormsService) {}
  @Get('rules') rules(@Council() c: string) { return this.svc.rules(c, RULES.waste); }
  @RequirePermission('admin.config') @Put('rules/:code') saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveRule(c, u || null, RULES.waste, code, b); }
  @RequirePermission('admin.config') @Post('rules/:code/confirm') confirmRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmRule(c, u || null, RULES.waste, code); }
  @Get('bin-types') binTypes(@Council() c: string) { return this.svc.binTypes(c); }
  @Get('levy-list') levy(@Council() c: string) { return this.svc.binLevyList(c); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listBinRequests(c, status); }
  @Post() lodge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lodgeBinRequest(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getBinRequest(c, id); }
  @Post(':id/approve') approve(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.approveBinRequest(c, u || null, id, b); }
  @Post(':id/deliver') deliver(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.deliverBinRequest(c, u || null, id, b); }
  @Post(':id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.declineBinRequest(c, u || null, id, b); }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawBinRequest(c, u || null, id); }
}

@Controller('api/nature-strip')
@PermModule('jobs')
export class NatureStripController {
  constructor(private readonly svc: CouncilFormsService) {}
  @Get('rules') rules(@Council() c: string) { return this.svc.rules(c, RULES.nature); }
  @RequirePermission('jobs.config') @Put('rules/:code') saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveRule(c, u || null, RULES.nature, code, b); }
  @RequirePermission('jobs.config') @Post('rules/:code/confirm') confirmRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmRule(c, u || null, RULES.nature, code); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listNatureStrip(c, status); }
  @Post() lodge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lodgeNatureStrip(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getNatureStrip(c, id); }
  @Post(':id/approve') approve(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.approveNatureStrip(c, u || null, id, b); }
  @Post(':id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.declineNatureStrip(c, u || null, id, b); }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawNatureStrip(c, u || null, id); }
}
