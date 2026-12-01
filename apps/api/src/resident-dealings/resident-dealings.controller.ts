import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { ResidentDealingsService } from './resident-dealings.service';

/* =============================================================================
 * Staff routes for build 21c, each under the module it belongs to:
 *   Governance            public speakers                       (governance)
 *   Organisation          claims against the council            (people)
 *   Community Engagement  volunteer applications, plaques       (community)
 *   Orders & Notices      impounded goods, vehicle surrenders   (orders)
 * ===========================================================================*/
const SPEAKER_RULES = ['speaker_close_hours', 'speaker_max_per_item'];
const IMPOUND_RULES = ['impound_release_fee', 'impound_vehicle_release_fee', 'impound_storage_daily'];

@Controller('api/gov-speakers')
@PermModule('governance')
export class GovSpeakersController {
  constructor(private readonly svc: ResidentDealingsService) {}
  @Get('rules') rules(@Council() c: string) { return this.svc.rules(c, SPEAKER_RULES); }
  @RequirePermission('admin.config') @Put('rules/:code') saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveRule(c, u || null, SPEAKER_RULES, code, b); }
  @RequirePermission('admin.config') @Post('rules/:code/confirm') confirmRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmRule(c, u || null, SPEAKER_RULES, code); }
  @Get('meetings') meetings(@Council() c: string) { return this.svc.openMeetings(c); }
  @Get() list(@Council() c: string, @Query('meetingId') meetingId?: string) { return this.svc.listSpeakers(c, meetingId); }
  @RequirePermission('governance.meeting') @Post() register(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.register(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getSpeaker(c, id); }
  @RequirePermission('governance.meeting') @Post(':id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideSpeaker(c, u || null, id, b); }
  @RequirePermission('governance.meeting') @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawSpeaker(c, u || null, id); }
}

@Controller('api/council-claims')
@PermModule('people')
export class CouncilClaimsController {
  constructor(private readonly svc: ResidentDealingsService) {}
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listClaims(c, status); }
  @Post() lodge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lodgeClaim(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getClaim(c, id); }
  @Post(':id/progress') progress(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.progressClaim(c, u || null, id, b); }
  @Post(':id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideClaim(c, u || null, id, b); }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawClaim(c, u || null, id); }
}

@Controller('api/volunteering')
@PermModule('community')
export class VolunteeringController {
  constructor(private readonly svc: ResidentDealingsService) {}
  @Get('programs') programs(@Council() c: string) { return this.svc.programs(c); }
  @Post('programs') saveProgram(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveProgram(c, u || null, b); }
  @Get('applications') list(@Council() c: string, @Query('status') status?: string) { return this.svc.listVolunteerApps(c, status); }
  @Post('applications') apply(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.applyToVolunteer(c, u || null, b); }
  @Get('applications/:id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getVolunteerApp(c, id); }
  @Post('applications/:id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideVolunteerApp(c, u || null, id, b); }
  @Post('applications/:id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawVolunteerApp(c, u || null, id); }
}

@Controller('api/plaque-nominations')
@PermModule('community')
export class PlaqueNominationsController {
  constructor(private readonly svc: ResidentDealingsService) {}
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listPlaques(c, status); }
  @Post() nominate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.nominatePlaque(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getPlaque(c, id); }
  @Post(':id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decidePlaque(c, u || null, id, b); }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawPlaque(c, u || null, id); }
}

@Controller('api/impounded')
@PermModule('orders')
export class ImpoundedController {
  constructor(private readonly svc: ResidentDealingsService) {}
  @Get('rules') rules(@Council() c: string) { return this.svc.rules(c, IMPOUND_RULES); }
  @RequirePermission('orders.config') @Put('rules/:code') saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveRule(c, u || null, IMPOUND_RULES, code, b); }
  @RequirePermission('orders.config') @Post('rules/:code/confirm') confirmRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmRule(c, u || null, IMPOUND_RULES, code); }
  @Get('surrenders') surrenders(@Council() c: string, @Query('status') status?: string) { return this.svc.listSurrenders(c, status); }
  @Post('surrenders') surrender(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.surrenderVehicle(c, u || null, b); }
  @Get('surrenders/:id') surrenderOne(@Council() c: string, @Param('id') id: string) { return this.svc.getSurrender(c, id); }
  @Post('surrenders/:id/decide') surrenderDecide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideSurrender(c, u || null, id, b); }
  @Post('surrenders/:id/withdraw') surrenderWithdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawSurrender(c, u || null, id); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listImpound(c, status); }
  @Post() record(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.recordImpound(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getImpound(c, id); }
  @Post(':id/owner') owner(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.identifyOwner(c, u || null, id, b); }
  @Post(':id/claim') claim(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.claimImpound(c, u || null, id, b); }
  @Post(':id/approve-release') approve(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.approveRelease(c, u || null, id, b); }
  @Post(':id/released') released(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.recordRelease(c, u || null, id, b); }
  @Post(':id/dispose') dispose(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.disposeImpound(c, u || null, id, b); }
}
