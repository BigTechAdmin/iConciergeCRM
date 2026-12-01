import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { LandTitlesService } from './land-titles.service';

/* =============================================================================
 * THE LAND TITLES REGISTER, STAFF ROUTES (build 17a). Part of Utilities,
 * Registry & Enterprises, so behind its switch and its permissions: view to
 * read, edit to open titles and lodge dealings and searches, config to set
 * and confirm fees, and register (its own permission, because registering a
 * dealing changes who owns land) to register, requisition or reject.
 * ===========================================================================*/
@Controller('api/land-titles')
@PermModule('councilsvc')
export class LandTitlesController {
  constructor(private readonly svc: LandTitlesService) {}

  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('fees') fees(@Council() c: string) { return this.svc.fees(c); }
  @RequirePermission('councilsvc.config') @Put('fees/:kind') saveFee(@Council() c: string, @ActingUser() u: string | null, @Param('kind') kind: string, @Body() b: any) { return this.svc.saveFee(c, u || null, kind, b); }
  @RequirePermission('councilsvc.config') @Post('fees/:kind/confirm') confirmFee(@Council() c: string, @ActingUser() u: string | null, @Param('kind') kind: string) { return this.svc.confirmFee(c, u || null, kind); }

  @Get('dealings') dealings(@Council() c: string, @Query('status') status?: string, @Query('titleId') titleId?: string) { return this.svc.listDealings(c, { status, titleId }); }
  @Get('dealings/:id') dealing(@Council() c: string, @Param('id') id: string) { return this.svc.getDealing(c, id); }
  @Post('dealings') lodge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lodge(c, u || null, b); }
  @RequirePermission('councilsvc.register') @Post('dealings/:id/register') register(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.register(c, u || null, id, b); }
  @RequirePermission('councilsvc.register') @Post('dealings/:id/requisition') requisition(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.requisition(c, u || null, id, b); }
  @Post('dealings/:id/answered') answered(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.requisitionAnswered(c, u || null, id); }
  @RequirePermission('councilsvc.register') @Post('dealings/:id/reject') reject(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.reject(c, u || null, id, b); }
  @Post('dealings/:id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdraw(c, u || null, id); }

  @Get('searches') searches(@Council() c: string, @Query('status') status?: string) { return this.svc.listSearches(c, status); }
  @Get('searches/:id') search(@Council() c: string, @Param('id') id: string) { return this.svc.getSearch(c, id); }
  @Post('searches') requestSearch(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.requestSearch(c, u || null, b); }
  @Post('searches/:id/issue') issue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.issueSearch(c, u || null, id); }
  @Post('searches/:id/refuse') refuse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.refuseSearch(c, u || null, id, b); }

  @Get('titles') titles(@Council() c: string, @Query('q') q?: string, @Query('status') status?: string) { return this.svc.listTitles(c, { search: q, status }); }
  @Get('titles/:id') title(@Council() c: string, @Param('id') id: string) { return this.svc.getTitle(c, id); }
  @Post('titles') createTitle(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createTitle(c, u || null, b); }
  @Post('titles/:id/status') titleStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setTitleStatus(c, u || null, id, b); }
}
