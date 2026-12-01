import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { RoomsService } from './rooms.service';
import { PANEL_JS, panelPage } from './room-panel.page';

/** Internal rooms for the officers who look after them (build 43), under Venue Hire. */
@PermModule('venue')
@Controller('api/rooms')
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}
  @Get() list(@Council() c: string) { return this.rooms.rooms(c); }
  @RequirePermission('venue.config') @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.rooms.saveRoom(c, u || null, b || {}); }
  @RequirePermission('venue.config') @Post(':id/panel-token') token(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.rooms.panelToken(c, u || null, id); }
  @Post(':id/sync') sync(@Council() c: string, @Param('id') id: string) { return this.rooms.pull(c, id); }
  @Get('bookings') bookings(@Council() c: string, @Query() q: any) { return this.rooms.bookings(c, q || {}); }
  @Post('bookings/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.rooms.cancel(c, u || null, id, { staff: true, reason: b?.reason }); }
  @Get('occupancy') occupancy(@Council() c: string, @Query() q: any) { return this.rooms.occupancy(c, q || {}); }
  @Post('release-no-shows') release(@Council() c: string) { return this.rooms.releaseNoShows(c).then((n) => ({ released: n })); }
}

/** Any member of staff books an internal room from My Workspace. No permission needed. */
@Controller('api/me/rooms')
export class MyRoomsController {
  constructor(private readonly rooms: RoomsService) {}
  @Get() mine(@Council() c: string, @ActingUser() u: string | null) { return this.rooms.mine(c, u || null); }
  @Get('available') available(@Council() c: string, @Query() q: any) { return this.rooms.available(c, q || {}); }
  @Post() book(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.rooms.book(c, u || null, b || {}); }
  @Post(':id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.rooms.cancel(c, u || null, id, { reason: b?.reason }); }
  @Post(':id/check-in') checkIn(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.rooms.checkIn(c, u || null, id); }
}

/** The room panel: read-only, protected by the room's own token, named council in
 *  the address because a wall tablet cannot send a header. Check-in is the only write. */
@Controller('api/public/room-panel')
export class RoomPanelController {
  constructor(private readonly rooms: RoomsService) {}
  @Public() @Get('panel.js') @Header('Content-Type', 'text/javascript; charset=utf-8') @Header('Cache-Control', 'public, max-age=300') js() { return PANEL_JS; }
  @Public() @RateLimit({ limit: 120, windowMs: 60_000 }) @Get(':council/:token') feed(@Param('council') c: string, @Param('token') t: string) { return this.rooms.panel(c, t); }
  @Public() @RateLimit({ limit: 30, windowMs: 60_000 }) @Get(':council/:token/page') @Header('Content-Type', 'text/html; charset=utf-8') page(@Param('council') c: string, @Param('token') t: string) { return this.rooms.panel(c, t).then((p) => panelPage(c, t, p.room)); }
  @Public() @RateLimit({ limit: 20, windowMs: 60_000 }) @Post(':council/:token/check-in') checkIn(@Param('council') c: string, @Param('token') t: string, @Body() b: any) { return this.rooms.panelCheckIn(c, t, String(b?.bookingId || '')); }
}
