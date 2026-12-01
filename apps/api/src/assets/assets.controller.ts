import { Body, Controller, Get, HttpCode, Param, Post, Delete, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { CapitalWipService } from './capital-wip.service';
import { AssetsService } from './assets.service';
import { AssetFeedService } from './asset-feed.service';
import { AssetVisionApiService } from './asset-vision-api.service';

@PermModule('assets')
@Controller('api/assets')
export class AssetsController {
  constructor(private readonly svc: AssetsService, private readonly feed: AssetFeedService, private readonly avApi: AssetVisionApiService, private readonly capWip: CapitalWipService) {}

  /* Asset Vision lifecycle data and forecasts (WP10.15, WP10.16), and the map
     beside the register. Declared before ':id' so they are not read as one. */
  @Get('map-points') mapPoints(@Council() c: string, @Query() q: any) { return this.feed.mapPoints(c, q || {}); }
  @Get('asset-vision/api') avApiSettings(@Council() c: string) { return this.avApi.settings(c); }
  @Post('asset-vision/api') @HttpCode(200) avApiSave(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.avApi.save(c, u || null, b || {}); }
  @Post('asset-vision/api/sync') @HttpCode(200) avApiSync(@Council() c: string, @ActingUser() u: string | null) { return this.avApi.sync(c, u || null); }
  @Get('asset-vision/imports') feedImports(@Council() c: string) { return this.feed.listImports(c); }
  @Get('asset-vision/imports/:id') feedImport(@Council() c: string, @Param('id') id: string) { return this.feed.getImport(c, id); }
  @Post('asset-vision/lifecycle') feedLifecycle(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.feed.loadLifecycle(c, u || null, b || {}); }
  @Post('asset-vision/forecast') feedForecast(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.feed.loadForecast(c, u || null, b || {}); }
  @Get('combined-forecast') combined(@Council() c: string, @Query('horizon') h?: string) { return this.feed.combinedForecast(c, h ? Number(h) : 10); }
  @Post(':id/external-ref') externalRef(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.feed.setExternalRef(c, u || null, id, b || {}); }

  @Get('summary') summary(@Council() c: string) { return this.svc.summary(c); }
  @Get('reconcile') reconcile(@Council() c: string) { return this.svc.reconcile(c); }
  @Get('special-schedule-7') ss7(@Council() c: string) { return this.svc.specialSchedule7(c); }

  // strategic asset management
  @Get('renewal-forecast') renewalForecast(@Council() c: string, @Query('horizon') h?: string) { return this.svc.renewalForecast(c, h ? Number(h) : 10); }
  @Get('works') works(@Council() c: string, @Query('status') s?: string, @Query('workType') wt?: string, @Query('year') y?: string, @Query('assetId') a?: string) { return this.svc.listWorks(c, { status: s, workType: wt, year: y, assetId: a }); }
  @Get('works-summary') worksSummary(@Council() c: string) { return this.svc.worksSummary(c); }
  @Post('works') saveWork(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveWork(c, u || null, b); }
  @Post('works/:id/remove') removeWork(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.removeWork(c, u || null, id); }
  @Get('service-levels') serviceLevels(@Council() c: string, @Query('classId') classId?: string) { return this.svc.listServiceLevels(c, classId); }
  @Post('service-levels') saveServiceLevel(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveServiceLevel(c, u || null, b); }
  @Post('service-levels/:id/remove') removeServiceLevel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.removeServiceLevel(c, u || null, id); }
  @Get('plans') plans(@Council() c: string) { return this.svc.listPlans(c); }
  @Post('plans') savePlan(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePlan(c, u || null, b); }
  // deterioration modelling
  @Get('deterioration-forecast') deterioration(@Council() c: string, @Query('horizon') h?: string) { return this.svc.deteriorationForecast(c, h ? Number(h) : 10); }
  @Get('deterioration-models') detModels(@Council() c: string) { return this.svc.listDeteriorationModels(c); }
  @Post('deterioration-models') saveDetModel(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveDeteriorationModel(c, u || null, b); }
  // work orders
  @Get('work-orders') workOrders(@Council() c: string, @Query('status') s?: string, @Query('woType') wt?: string, @Query('assetId') a?: string) { return this.svc.listWorkOrders(c, { status: s, woType: wt, assetId: a }); }
  @Get('work-order-summary') woSummary(@Council() c: string) { return this.svc.workOrderSummary(c); }
  @Post('work-orders') saveWorkOrder(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveWorkOrder(c, u || null, b); }
  @Post('work-orders/:id/remove') removeWorkOrder(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.removeWorkOrder(c, u || null, id); }
  // work in progress
  /* Build 46 (demo A1): capital job costs to the work in progress asset. Declared before ':id'. */
  @Get('wip/job-costs') wipJobCosts(@Council() c: string, @Query('assetId') assetId?: string) { return this.capWip.preview(c, assetId); }
  @Post('wip/job-costs') @RequirePermission('assets.edit') wipJobCostsMove(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.capWip.transfer(c, u || null, b || {}); }
  @Get('wip/job-costs/setting') wipJobCostsSetting(@Council() c: string) { return this.capWip.setting(c); }
  @Post('wip/job-costs/setting') @RequirePermission('assets.edit') wipJobCostsSave(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.capWip.saveSetting(c, u || null, b?.capitalToWip === true); }
  @Get('wip') wip(@Council() c: string) { return this.svc.listWip(c); }
  @Post('wip') createWip(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createWip(c, u || null, b); }
  @Post(':id/wip-cost') addWipCost(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addWipCost(c, u || null, id, b); }
  @Post(':id/capitalise') capitalise(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.capitaliseWip(c, u || null, id, b); }
  // impairment + custom fields
  @Post(':id/impair') impair(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.impair(c, u || null, id, b); }
  @Post(':id/custom-fields') customFields(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveCustomFields(c, u || null, id, b.customData || b); }
  @Post(':id/assessments') addAssessment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addAssessment(c, u || null, id, b); }
  @Post('assessments/:aid/remove') removeAssessment(@Council() c: string, @ActingUser() u: string | null, @Param('aid') aid: string) { return this.svc.removeAssessment(c, u || null, aid); }
  @Post(':id/strategic') strategic(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.updateStrategic(c, u || null, id, b); }

  // classes
  @Get('classes') classes(@Council() c: string) { return this.svc.listClasses(c); }
  @Post('classes') saveClass(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveClass(c, u || null, b); }

  // assets
  @Get('list') list(@Council() c: string, @Query('q') q?: string, @Query('classId') classId?: string, @Query('status') status?: string) { return this.svc.listAssets(c, { q, classId, status }); }
  /* How many assets the same filters really match, and what they are carried at.
     The register above returns 500 in asset-number order, which on a council
     that holds every road segment and streetlight component is a fraction of the
     register, and the carrying total taken from it reconciled to nothing.
     Separate endpoint, called once per screen open; see common/register-cap.ts. */
  @Get('list/count') listCount(@Council() c: string, @Query('q') q?: string, @Query('classId') classId?: string, @Query('status') status?: string) { return this.svc.assetsCount(c, { q, classId, status }); }
  @Get(':id') asset(@Council() c: string, @Param('id') id: string) { return this.svc.getAsset(c, id); }
  @Post() saveAsset(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveAsset(c, u || null, b); }
  @Post(':id/revalue') revalue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.revalue(c, u || null, id, b); }
  @Post(':id/dispose') dispose(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.dispose(c, u || null, id, b); }
  @Post(':id/condition') condition(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.updateCondition(c, u || null, id, b); }

  // components
  @Post(':id/components') saveComponent(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveComponent(c, u || null, id, b); }
  @Delete('components/:cid') delComponent(@Council() c: string, @ActingUser() u: string | null, @Param('cid') cid: string) { return this.svc.deleteComponent(c, u || null, cid); }

  // depreciation
  @Post('depreciation-run') depreciation(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.runDepreciation(c, u || null, b?.asOf, b?.preview === true); }
}
