import { Body, Controller, Get, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { PortalAuthGuard } from '../portal/portal.guard';
import { PortalUser } from '../portal/portal.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { PortalService } from '../portal/portal.service';
import { LibrariesService } from './libraries.service';

/** Library membership checks and equipment loans (build 43), under Venue Hire. */
@PermModule('venue')
@Controller('api/libraries')
export class LibrariesController {
  constructor(private readonly svc: LibrariesService) {}
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @RequirePermission('venue.config') @Post('settings') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b || {}); }
  @Get('venues') venues(@Council() c: string) { return this.svc.libraryVenues(c); }
  @RequirePermission('venue.config') @Post('venues') setVenues(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.setLibraryVenues(c, u || null, b?.venueIds || []); }
  @Post('check') check(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.test(c, String(b?.memberNumber || ''), u || null); }
  @Get('checks') checks(@Council() c: string) { return this.svc.checks(c); }
  @Get('items') items(@Council() c: string) { return this.svc.items(c); }
  @RequirePermission('venue.config') @Post('items') saveItem(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveItem(c, u || null, b || {}); }
  @Get('loans') loans(@Council() c: string, @Query() q: any) { return this.svc.loans(c, q || {}); }
  @Post('loans') request(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.request(c, { userId: u || null }, b || {}); }
  @Post('loans/:id/issue') issue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.issue(c, u || null, id); }
  @Post('loans/:id/return') giveBack(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.giveBack(c, u || null, id); }
  @Post('loans/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancel(c, { userId: u || null }, id); }
}

const WRITE = { limit: Number(process.env.PORTAL_WRITE_RATE_LIMIT ?? 30), windowMs: 60_000, scope: 'user' as const };

/** Library loans and the member check in the resident app, behind the Venue Bookings switch. */
@Public()
@UseGuards(PortalAuthGuard)
@Controller('api/portal/library')
export class PortalLibraryController {
  constructor(private readonly svc: LibrariesService, private readonly portal: PortalService) {}
  private me(u: any): string { if (!u?.customerId) throw new NotFoundException('Sign in first.'); return u.customerId; }
  private on(c: string) { return this.portal.assertResidentModule(c, 'venue_bookings', 'Venue Bookings'); }
  @Get() home(@Council() c: string, @PortalUser() u: any) { const me = this.me(u); return this.on(c).then(() => this.svc.portalHome(c, me)); }
  @RateLimit({ limit: 10, windowMs: 60_000, scope: 'user' }) @Post('check') check(@Council() c: string, @PortalUser() u: any, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.svc.check(c, String(b?.memberNumber || ''), { customerId: me })).then((r: any) => ({ valid: r.valid, rate: r.rate, message: r.message, memberMask: r.memberMask || null })); }
  @RateLimit(WRITE) @Post('loans') request(@Council() c: string, @PortalUser() u: any, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.svc.request(c, { customerId: me }, { itemId: b?.itemId, memberNumber: b?.memberNumber, notes: b?.notes })); }
  @RateLimit(WRITE) @Post('loans/:id/cancel') cancel(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.me(u); return this.on(c).then(() => this.svc.cancel(c, { customerId: me }, id)); }
}
