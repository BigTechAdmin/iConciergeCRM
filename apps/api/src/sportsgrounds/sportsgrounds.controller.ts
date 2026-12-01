import { Body, Controller, Get, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { PortalAuthGuard } from '../portal/portal.guard';
import { PortalUser } from '../portal/portal.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { PortalService } from '../portal/portal.service';
import { SportsgroundsService } from './sportsgrounds.service';

/** Sportsground seasonal allocation (build 43), under Venue Hire. Setting a season
 *  up and issuing it needs the Venue Hire configuration permission. */
@PermModule('venue')
@Controller('api/sportsgrounds')
export class SportsgroundsController {
  constructor(private readonly svc: SportsgroundsService) {}
  @Get('lookups') lookups(@Council() c: string) { return this.svc.lookups(c); }
  @Get('seasons') seasons(@Council() c: string) { return this.svc.seasons(c); }
  @RequirePermission('venue.config') @Post('seasons') saveSeason(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSeason(c, u || null, b || {}); }
  @Get('seasons/:id') season(@Council() c: string, @Param('id') id: string) { return this.svc.season(c, id); }
  @RequirePermission('venue.config') @Post('seasons/:id/action') action(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.seasonAction(c, u || null, id, String(b?.action || '')); }
  @Get('seasons/:id/applications') applications(@Council() c: string, @Param('id') id: string) { return this.svc.applications(c, id); }
  @Get('seasons/:id/grid') grid(@Council() c: string, @Param('id') id: string) { return this.svc.grid(c, id); }
  @Post('seasons/:id/allocations') allocate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveAllocation(c, u || null, id, b || {}); }
  @Post('allocations/:id/remove') remove(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.removeAllocation(c, u || null, id); }
  @RequirePermission('venue.config') @Post('seasons/:id/issue') issue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.issue(c, u || null, id, { allowClashes: b?.allowClashes === true }); }
  @Get('applications/:id') application(@Council() c: string, @Param('id') id: string) { return this.svc.application(c, id); }
  @Post('applications/:id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decline(c, u || null, id, b?.note); }
  @Get('weather-closures') weather(@Council() c: string) { return this.svc.weatherClosures(c); }
  @Post('weather-closures') closeForWeather(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.weatherClosure(c, u || null, b || {}); }
  @Get('conditions') conditions(@Council() c: string, @Query('venueId') v?: string) { return this.svc.conditions(c, v); }
  @Post('conditions') saveCondition(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCondition(c, u || null, b || {}); }
}

const WRITE = { limit: Number(process.env.PORTAL_WRITE_RATE_LIMIT ?? 30), windowMs: 60_000, scope: 'user' as const };
const UPLOAD = { limit: Number(process.env.PORTAL_UPLOAD_RATE_LIMIT ?? 20), windowMs: 60_000, scope: 'user' as const };

/** A club applies for its season's grounds in the resident app, behind the Venue
 *  Bookings switch. Every route is scoped to the signed-in resident's own applications. */
@Public()
@UseGuards(PortalAuthGuard)
@Controller('api/portal/sportsgrounds')
export class PortalSportsgroundsController {
  constructor(private readonly svc: SportsgroundsService, private readonly portal: PortalService) {}
  private me(u: any): string { if (!u?.customerId) throw new NotFoundException('Sign in to apply for a seasonal allocation.'); return u.customerId; }
  private on(c: string) { return this.portal.assertResidentModule(c, 'venue_bookings', 'Venue Bookings'); }
  @Get() home(@Council() c: string, @PortalUser() u: any) { const me = this.me(u); return this.on(c).then(() => this.svc.portalHome(c, me)); }
  @RateLimit(WRITE) @Post('applications') start(@Council() c: string, @PortalUser() u: any, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.svc.portalStart(c, me, b || {})); }
  @Get('applications/:id') application(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.me(u); return this.on(c).then(() => this.svc.portalApplication(c, me, id)); }
  @RateLimit(WRITE) @Post('applications/:id') save(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.svc.portalSave(c, me, id, b || {})); }
  @RateLimit(UPLOAD) @Post('applications/:id/documents') addDoc(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.svc.portalAddDocument(c, me, id, b || {})); }
  @RateLimit(WRITE) @Post('applications/:id/documents/:docId/remove') removeDoc(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Param('docId') d: string) { const me = this.me(u); return this.on(c).then(() => this.svc.portalRemoveDocument(c, me, id, d)); }
  @RateLimit(WRITE) @Post('applications/:id/submit') submit(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.me(u); return this.on(c).then(() => this.svc.portalSubmit(c, me, id)); }
  @RateLimit(WRITE) @Post('applications/:id/withdraw') withdraw(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.me(u); return this.on(c).then(() => this.svc.portalWithdraw(c, me, id)); }
}
