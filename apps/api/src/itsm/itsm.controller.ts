import { Body, Controller, Delete, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { ItsmService } from './itsm.service';
import { ItsmConfigService } from './itsm-config.service';
import { ItsmCmdbService } from './itsm-cmdb.service';
import { ItsmProvisionService } from './itsm-provision.service';
import { Actor } from './itsm.shared';

const actor = (u: any): Actor => ({ id: u?.id || null, permissions: u?.permissions || [], displayName: u?.displayName || null });

/**
 * IT Service Management for the IT team (build 41). Gated @PermModule('itsm'):
 * reads need itsm.view, writes itsm.edit. Finer rights are their own ticks:
 * itsm.change (raise changes and releases), itsm.cab (CAB member), itsm.assets
 * (IT asset manager), itsm.reopen (reopen resolved records), itsm.admin
 * (settings, and moving a record outside its allowed moves with a reason).
 * Literal paths are declared before ':id'.
 */
@PermModule('itsm')
@Controller('api/itsm')
export class ItsmController {
  constructor(private readonly svc: ItsmService, private readonly cfg: ItsmConfigService, private readonly cmdb: ItsmCmdbService, private readonly prov: ItsmProvisionService) {}

  // Dashboard, lists, calendar
  @Get('dashboard') dashboard(@Council() c: string, @CurrentUser() u: any) { return this.svc.dashboard(c, actor(u)); }
  @Get('lookups') lookups(@Council() c: string) { return this.cfg.lookups(c); }
  @Get('records') list(@Council() c: string, @CurrentUser() u: any, @Query() q: any) { return this.svc.list(c, actor(u), q || {}); }
  @Get('records/count') count(@Council() c: string, @Query() q: any) { return this.svc.count(c, q || {}).then((n) => ({ count: n })); }
  @Get('change-calendar') calendar(@Council() c: string, @CurrentUser() u: any, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.changeCalendar(c, actor(u), f, t); }
  @Get('change-clashes') clashes(@Council() c: string, @Query('id') id: string, @Query('start') s: string, @Query('end') e: string) { return this.svc.clashes(c, id || null, s, e); }
  @Get('knowledge/suggest') suggest(@Council() c: string, @Query('q') q: string) { return this.svc.suggest(c, q); }
  @Post('sweep') @RequirePermission('itsm.admin') sweep(@Council() c: string) { return this.svc.sweep(c); }

  // Records
  @Post('records') create(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.create(c, actor(u), b || {}); }
  @Get('records/:id') get(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.get(c, actor(u), id); }
  @Get('records/:id/reuse-count') reuse(@Council() c: string, @Param('id') id: string) { return this.svc.reuseCount(c, id).then((n) => ({ count: n })); }
  @Post('records/:id') update(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.update(c, actor(u), id, b || {}); }
  @Post('records/:id/assign') assign(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.assign(c, actor(u), id, b || {}); }
  @Post('records/:id/reopen') @RequirePermission('itsm.reopen') reopen(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.reopen(c, actor(u), id, b?.reason); }
  @Post('records/:id/status') status(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.changeStatus(c, actor(u), id, b || {}); }
  @Post('records/:id/links') link(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.link(c, actor(u), id, b || {}); }
  @Post('records/:id/links/:linkId/remove') unlink(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Param('linkId') l: string, @Body() b: any) { return this.svc.unlink(c, actor(u), id, l, b?.reason); }
  @Post('records/:id/watch') watch(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.watch(c, actor(u), id, b?.on !== false, b?.userId); }
  @Post('records/:id/comments') comment(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.comment(c, actor(u), id, b || {}); }
  @Post('records/:id/tasks') addTask(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.addTask(c, actor(u), id, b || {}); }
  @Post('records/:id/tasks/:taskId') setTask(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Param('taskId') t: string, @Body() b: any) { return this.svc.setTask(c, actor(u), id, t, b || {}); }
  @Post('records/:id/time') time(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.logTime(c, actor(u), id, b || {}); }
  @Post('records/:id/knowledge') article(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.linkArticle(c, actor(u), id, b || {}); }
  @Post('records/:id/reuse') useSolution(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.useIncidentAsSolution(c, actor(u), id, b?.sourceId); }

  // Approvals (the CAB decides changes here too)
  @Get('approvals/mine') myApprovals(@Council() c: string, @CurrentUser() u: any) { return this.svc.myApprovals(c, actor(u)); }
  @Post('approvals/:id') decide(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.decide(c, actor(u), id, b?.decision, b?.note); }

  // Configuration items and IT assets
  @Get('cmdb') cis(@Council() c: string, @Query() q: any) { return this.cmdb.list(c, q || {}); }
  @Get('cmdb/export') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="it-assets.csv"') exportCis(@Council() c: string) { return this.cmdb.exportCsv(c); }
  @Get('cmdb/fixed-assets') fixedAssets(@Council() c: string, @Query('q') q?: string) { return this.cmdb.unlinkedFixedAssets(c, q); }
  @Post('cmdb') @RequirePermission('itsm.assets') saveCi(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.cmdb.save(c, actor(u), b || {}); }
  @Post('cmdb/import') @RequirePermission('itsm.assets') importCis(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.cmdb.importCsv(c, actor(u), b || {}); }
  @Post('cmdb/from-fixed-asset') @RequirePermission('itsm.assets') fromAsset(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.cmdb.fromFixedAsset(c, actor(u), b || {}); }
  @Get('cmdb/:id') getCi(@Council() c: string, @Param('id') id: string) { return this.cmdb.get(c, id); }
  @Get('cmdb/:id/graph') graph(@Council() c: string, @Param('id') id: string, @Query('depth') d?: string) { return this.cmdb.graph(c, id, Number(d) || 2); }
  @Get('cmdb/:id/impact') impact(@Council() c: string, @Param('id') id: string) { return this.cmdb.impact(c, id); }
  @Post('cmdb/:id/status') @RequirePermission('itsm.assets') ciStatus(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.cmdb.setStatus(c, actor(u), id, b || {}); }
  @Post('cmdb/:id/relations') @RequirePermission('itsm.assets') relate(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.cmdb.relate(c, actor(u), id, b || {}); }
  @Post('cmdb/:id/relations/:relId/remove') @RequirePermission('itsm.assets') unrelate(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Param('relId') r: string) { return this.cmdb.unrelate(c, actor(u), id, r); }

  // Software installation
  @Get('provisioning') provisioning(@Council() c: string, @Query('status') s?: string) { return this.prov.list(c, { status: s }); }
  @Post('provisioning/test') @RequirePermission('itsm.admin') testProvisioning(@Council() c: string) { return this.prov.test(c); }
  @Post('provisioning/run') @RequirePermission('itsm.admin') runProvisioning(@Council() c: string) { return this.prov.run(c); }
  @Post('provisioning/:id/retry') retry(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.prov.retry(c, actor(u), id); }

  // Settings (ITSM administrator)
  @Get('settings') settings(@Council() c: string) { return this.cfg.settings(c); }
  @Post('settings') @RequirePermission('itsm.admin') saveSettings(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.cfg.saveSettings(c, u?.id || null, b || {}); }
  @Get('teams') teams(@Council() c: string) { return this.cfg.teams(c); }
  @Post('teams') @RequirePermission('itsm.admin') saveTeam(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.cfg.saveTeam(c, u?.id || null, b || {}); }
  @Get('teams/:id') team(@Council() c: string, @Param('id') id: string) { return this.cfg.team(c, id); }
  @Post('teams/:id/members') @RequirePermission('itsm.admin') saveMembers(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.cfg.saveTeamMembers(c, u?.id || null, id, b || {}); }
  @Delete('teams/:id') @RequirePermission('itsm.admin') removeTeam(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.cfg.removeTeam(c, u?.id || null, id); }
  @Get('config/:kind') config(@Council() c: string, @Param('kind') k: string) { return this.cfg.list(c, k); }
  @Post('config/:kind') @RequirePermission('itsm.admin') saveConfig(@Council() c: string, @CurrentUser() u: any, @Param('kind') k: string, @Body() b: any) { return this.cfg.save(c, u?.id || null, k, b || {}); }
  @Delete('config/:kind/:id') @RequirePermission('itsm.admin') removeConfig(@Council() c: string, @CurrentUser() u: any, @Param('kind') k: string, @Param('id') id: string) { return this.cfg.remove(c, u?.id || null, k, id); }
}

/**
 * IT help in My Workspace (build 41): anybody signed in may log an incident, see
 * knowledge suggestions as they type, order from the catalogue, follow their own
 * records, reply, cancel before work starts, and decide the approvals that are
 * theirs (or that they are acting for). Every read is the signed-in person's own;
 * there is no PermModule because nothing here reaches another person's record.
 */
@Controller('api/me/it')
export class MyItController {
  constructor(private readonly svc: ItsmService) {}
  @Get('catalogue') catalogue(@Council() c: string) { return this.svc.catalogue(c); }
  @Get('catalogue/:itemId/form') itemForm(@Council() c: string, @Param('itemId') id: string) { return this.svc.itemForm(c, id); }
  @Get('devices') devices(@Council() c: string, @CurrentUser() u: any) { return this.svc.myDevices(c, actor(u)); }
  @Get('suggest') suggest(@Council() c: string, @Query('q') q: string) { return this.svc.suggest(c, q); }
  @Get('records') records(@Council() c: string, @CurrentUser() u: any) { return this.svc.myRecords(c, actor(u)); }
  @Get('records/:id') record(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.get(c, { ...actor(u), permissions: [] }, id); }
  @Post('incidents') logIncident(@Council() c: string, @CurrentUser() u: any, @Body() b: any) {
    return this.svc.create(c, actor(u), { recordType: 'incident', title: b?.title, description: b?.description, categoryId: b?.categoryId, impact: b?.impact, urgency: b?.urgency, location: b?.location, ciIds: b?.ciIds }, { selfService: true })
      .then((r) => this.svc.get(c, { ...actor(u), permissions: [] }, r.id));
  }
  @Post('orders') order(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.order(c, actor(u), b || {}).then((r: any) => this.svc.get(c, { ...actor(u), permissions: [] }, r.id)); }
  @Post('records/:id/comments') comment(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.comment(c, { ...actor(u), permissions: [] }, id, { body: b?.body }).then(() => this.svc.get(c, { ...actor(u), permissions: [] }, id));
  }
  @Post('records/:id/cancel') cancel(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.cancelOwn(c, actor(u), id, b?.reason).then(() => this.svc.get(c, { ...actor(u), permissions: [] }, id));
  }
  @Get('approvals') approvals(@Council() c: string, @CurrentUser() u: any) { return this.svc.myApprovals(c, actor(u)); }
  @Post('approvals/:id') decide(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.decide(c, actor(u), id, b?.decision, b?.note).then((r: any) => ({ id: r.id, reference: r.reference, status: r.statusLabel, approvalState: r.approvalState }));
  }
}
