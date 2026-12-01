import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, PermScope, RequirePermission } from '../auth/auth.decorators';
import { PermitReviewsService } from './permit-reviews.service';

/* =============================================================================
 * REVIEWS OF DETERMINATION (Permits & Approvals) and BOND REFUND CLAIMS
 * (Financials, Trust Register), staff routes (build 21a).
 * ===========================================================================*/
@Controller('api/permit-reviews')
@PermModule('permits')
export class PermitReviewsController {
  constructor(private readonly svc: PermitReviewsService) {}
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('rules') rules(@Council() c: string) { return this.svc.rules(c); }
  @RequirePermission('admin.config') @Put('rules/:code') saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveRule(c, u || null, code, b); }
  @RequirePermission('admin.config') @Post('rules/:code/confirm') confirmRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmRule(c, u || null, code); }
  @Get('permits/:id/reviewable') reviewable(@Council() c: string, @Param('id') id: string) { return this.svc.reviewable(c, id).then((r) => ({ about: r.about, canReview: r.canReview, reason: r.reason, daysLeft: r.daysLeft })); }
  @Post('permits/:id') request(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.requestReview(c, u || null, id, b); }
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listReviews(c, status); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getReview(c, id); }
  @RequirePermission('permits.edit') @Post(':id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideReview(c, u || null, id, b); }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawReview(c, u || null, id); }
}

@Controller('api/bond-claims')
@PermModule('finance')
@PermScope('receivables')
export class BondClaimsController {
  constructor(private readonly svc: PermitReviewsService) {}
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.listClaims(c, status); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.getClaim(c, id); }
  @Post('holdings/:id') lodge(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.lodgeClaim(c, u || null, id, b); }
  @Post(':id/inspection') inspect(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.inspectClaim(c, u || null, id, b); }
  @Post(':id/refund') refund(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.raiseRefund(c, u || null, id, b); }
  @Post(':id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.declineClaim(c, u || null, id, b); }
}
