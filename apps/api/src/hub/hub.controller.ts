import { Body, Controller, ForbiddenException, Get, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { XLSX_CONTENT_TYPE } from '../common/xlsx';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Perms } from '../common/perms.decorator';
import { CurrentUser, PermModule, PermScope, RequirePermission, hasPermission } from '../auth/auth.decorators';
import { TrustService } from './trust.service';
import { HubService } from './hub.service';

/**
 * The property as the hub (WP14.02, WP14.04). Reading needs property.view; the
 * summary then drops each section the officer cannot open, in the service.
 */
@PermModule('property')
@Controller('api/hub')
export class HubController {
  constructor(private readonly svc: HubService) {}

  @Get('properties/:id/summary')
  summary(@Council() c: string, @Perms() p: string[], @Param('id') id: string) { return this.svc.summary(c, p, id); }

  @Get('addresses') addresses(@Council() c: string, @Query('state') s?: string) { return this.svc.alignmentList(c, s); }
  @Post('addresses/registry')
  load(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.loadRegistry(c, u || null, b?.rows, b?.source); }
  @Post('addresses/check')
  check(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.checkAlignment(c, u || null, b?.propertyId); }
  @Patch('addresses/:propertyId/accept')
  accept(@Council() c: string, @ActingUser() u: string | null, @Param('propertyId') id: string, @Body() b: any) {
    return this.svc.acceptAlignment(c, u || null, id, b?.reason);
  }
}

/**
 * One name and address register (WP14.01, WP14.05). Opening a person's roles
 * needs customers.view; each role is then shown only to an officer who can open
 * its module. Linking a creditor needs finance.edit, an employee people.edit,
 * checked in the service because one route serves both.
 */
@PermModule('customers')
@Controller('api/nar')
export class NarController {
  constructor(private readonly svc: HubService) {}

  @Get('customers/:id/roles')
  roles(@Council() c: string, @Perms() p: string[], @Param('id') id: string) { return this.svc.customerRoles(c, p, id); }
  @Get(':kind/:id/matches')
  matches(@Council() c: string, @Perms() p: string[], @Param('kind') k: string, @Param('id') id: string) { return this.svc.matches(c, p, k, id); }
  @Post(':kind/:id/link') @RequirePermission('customers.view')
  link(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('kind') k: string, @Param('id') id: string, @Body() b: any) {
    return this.svc.link(c, u || null, p, k, id, b?.customerId || null);
  }
}

/** Rating reviews (WP14.07): read with rates.view, worked with rates.edit. */
@PermModule('rates')
@Controller('api/rating-reviews')
export class RatingReviewController {
  constructor(private readonly svc: HubService) {}

  @Get('settings') settings(@Council() c: string) { return this.svc.reviewSettings(c); }
  @Patch('settings') @RequirePermission('rates.config')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveReviewSettings(c, u || null, b || {}); }
  @Get() list(@Council() c: string, @Query('status') s?: string) { return this.svc.reviews(c, s); }
  @Post() raise(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.raiseReview(c, u || null, b); }
  @Patch(':id') resolve(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.resolveReview(c, u || null, id, b);
  }
}

/**
 * The trust register (WP14.01, WP14.05). Under Financials, read and worked with
 * the receivables permissions, as the debtors are.
 */
@PermModule('finance')
@PermScope('receivables')
@Controller('api/trust')
export class TrustController {
  constructor(private readonly svc: TrustService) {}

  @Get() list(@Council() c: string, @Query() q: any) { return this.svc.list(c, q || {}); }
  @Post() create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.create(c, u || null, b || {}); }
  @Post('sync') sync(@Council() c: string, @ActingUser() u: string | null) { return this.svc.sync(c, u || null); }
  @Patch(':id/close') close(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.close(c, u || null, id, b || {});
  }

  /* The trust module (M07 WP02.04 to .07, .09, .10, .15, .16, .24). */
  @Get('categories') categories(@Council() c: string) { return this.svc.categories(c); }
  @Put('categories') saveCategory(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCategory(c, u || null, b || {}); }
  @Put('types') saveType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, b || {}); }
  @Post('historical') @HttpCode(200) importHistorical(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importHistorical(c, u || null, b || {}); }
  @Get('listing') listing(@Council() c: string, @Query() q: any) { return this.svc.listing(c, q || {}); }
  @Get('listing.xlsx') async listingXlsx(@Council() c: string, @Query() q: any, @Res() res: Response) {
    res.setHeader('Content-Type', XLSX_CONTENT_TYPE); res.setHeader('Content-Disposition', 'attachment; filename="trust-listing.xlsx"'); res.send(await this.svc.listingXlsx(c, q || {}));
  }
  @Get('reconciliation') reconciliation(@Council() c: string) { return this.svc.reconciliation(c); }
  @Get('refunds') refunds(@Council() c: string, @Query('holdingId') h?: string) { return this.svc.refunds(c, h); }
  @Get(':id/refund-defaults') refundDefaults(@Council() c: string, @Param('id') id: string) { return this.svc.refundDefaults(c, id); }
  @Post(':id/refunds') @HttpCode(200) requestRefund(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.requestRefund(c, u || null, id, b || {}); }
  @Post('refunds/:id/confirm-bank') @HttpCode(200) confirmBank(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.confirmRefundBank(c, u || null, id, b || {}); }
  @Post('refunds/:id/approve') @HttpCode(200) approveRefund(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() user: any, @Param('id') id: string) {
    if (!hasPermission(user?.permissions, 'finance.edit')) throw new ForbiddenException('Approving a trust refund raises an accounts payable bill, so it needs the Financials edit permission.');
    return this.svc.approveRefund(c, u || null, id);
  }
  @Post('refunds/:id/decline') @HttpCode(200) declineRefund(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.declineRefund(c, u || null, id, b || {}); }
  @Post(':id/interest') @HttpCode(200) postInterest(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.postInterest(c, u || null, id, b || {}); }
}
