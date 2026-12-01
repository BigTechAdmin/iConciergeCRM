import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission, PermModule } from '../auth/auth.decorators';
import { VenueExtrasService } from './venue-extras.service';

/** Venue hire: terms by hirer type, pricing rules, resources, closures,
 *  change rules and direct confirmation (M18; migration 0397). Setting them
 *  up is configuration; using them on a booking is ordinary venue work. */
@PermModule('venue')
@Controller('api/venue/hire')
export class VenueExtrasController {
  constructor(private readonly svc: VenueExtrasService) {}

  @Get('terms') terms(@Council() c: string, @Query() q: any) { return this.svc.terms(c, q); }
  @Post('terms') @RequirePermission('admin.config') saveTerms(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveTerms(c, u, b || {}); }
  @Get('terms/for') termsFor(@Council() c: string, @Query('venueId') v: string, @Query('feeCategoryId') f: string) { return this.svc.termsFor(c, v, f || null); }
  @Get('bookings/:id/terms') bookingTerms(@Council() c: string, @Param('id') id: string) { return this.svc.bookingTerms(c, id); }
  @Post('bookings/:id/terms') acceptTerms(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.acceptTerms(c, id, b?.termsId, { userId: u }); }

  @Get('pricing-rules') pricingRules(@Council() c: string) { return this.svc.pricingRules(c); }
  @Post('pricing-rules') @RequirePermission('admin.config') savePricingRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePricingRule(c, u, b || {}); }

  @Get('resources') resources(@Council() c: string, @Query() q: any) { return this.svc.resources(c, q); }
  @Post('resources') @RequirePermission('admin.config') saveResource(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveResource(c, u, b || {}); }
  @Get('resources/schedule') resourceSchedule(@Council() c: string, @Query() q: any) { return this.svc.resourceSchedule(c, q); }
  @Get('bookings/:id/resources') bookingResources(@Council() c: string, @Param('id') id: string) { return this.svc.bookingResources(c, id); }
  /* BR-20: copy a booking to new dates, re-priced at today's rates, through the same checks. */
  @Post('bookings/:id/copy') copy(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.copyBooking(c, u, id, b || {}); }
  @Put('bookings/:id/resources') setBookingResources(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setBookingResources(c, u, id, b?.items || []); }

  @Get('closures') closures(@Council() c: string) { return this.svc.closures(c); }
  @Post('closures') saveClosure(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveClosure(c, u, b || {}); }
  @Get('closures/:id/preview') closurePreview(@Council() c: string, @Param('id') id: string) { return this.svc.closurePreview(c, id); }
  @Post('closures/:id/apply') applyClosure(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.applyClosure(c, u, id); }

  @Get('change-rules') changeRules(@Council() c: string) { return this.svc.changeRules(c); }
  @Post('change-rules') @RequirePermission('admin.config') saveChangeRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveChangeRule(c, u, b || {}); }
  @Get('changes') changes(@Council() c: string, @Query() q: any) { return this.svc.changeRequests(c, q); }
  @Post('bookings/:id/changes') requestChange(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.requestChange(c, { userId: u }, id, b || {}); }
  @Post('changes/:id/apply') applyChange(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.applyChange(c, u, id); }
  @Post('changes/:id/decline') declineChange(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.declineChange(c, u, id, b || {}); }

  @Get('public-view') publicSettings(@Council() c: string) { return this.svc.publicSettings(c); }
  @Put('public-view/:venueId') @RequirePermission('admin.config') savePublic(@Council() c: string, @ActingUser() u: string | null, @Param('venueId') id: string, @Body() b: any) { return this.svc.savePublic(c, u, id, b || {}); }

  @Get('approval-rules') approvalRules(@Council() c: string) { return this.svc.approvalRules(c); }
  @Post('approval-rules') @RequirePermission('admin.config') saveApprovalRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveApprovalRule(c, u, b || {}); }
}
