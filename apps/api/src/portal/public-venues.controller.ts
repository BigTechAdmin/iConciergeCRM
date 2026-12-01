import { Controller, Get, Param, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { Public } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { PortalService } from './portal.service';

/** The public venue view (M18 BR-16): venues and their free and booked times
 *  without signing in. Signing in is needed only to book. No hirer, booking
 *  number or event name is ever returned, and a venue the council keeps off
 *  the public view is not found. Rate limited by address because it is open
 *  to anybody. */
@Controller('api/public/venues')
export class PublicVenuesController {
  constructor(private readonly portal: PortalService) {}
  @Public() @RateLimit({ limit: 120, windowMs: 60_000 })
  @Get() list(@Council() c: string, @Query('venueType') venueType?: string, @Query('attendees') attendees?: string) { return this.portal.publicVenues(c, { venueType, attendees }); }
  @Public() @RateLimit({ limit: 120, windowMs: 60_000 })
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.portal.publicVenueView(c, id); }
  @Public() @RateLimit({ limit: 120, windowMs: 60_000 })
  @Get(':id/calendar') calendar(@Council() c: string, @Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) { return this.portal.publicCalendar(c, id, from, to); }
}
