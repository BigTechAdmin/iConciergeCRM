import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission, PermModule } from '../auth/auth.decorators';
import { PermitsService } from './permits.service';

/**
 * Permits & Approvals. Gated `@PermModule('permits')`: reads need permits.view,
 * writes need permits.edit.
 */
@PermModule('permits')
@Controller('api/permits')
export class PermitsController {
  constructor(private readonly svc: PermitsService) {}

  @Get('summary') summary(@Council() c: string) { return this.svc.summary(c); }

  // permit types (config)
  @Get('types') types(@Council() c: string, @Query('activeOnly') a?: string) { return this.svc.listTypes(c, { activeOnly: a === 'true' }); }
  /* ---------------------------------------------------------------------------
   * THE PERMIT CATALOGUE IS CONFIGURATION, NOT CASEWORK.
   *
   * A permit type, and above all its FIELD definitions, is the schema other people's records are created FROM: change it and
   * every permit in the council — past and future — is affected, along with what
   * residents are offered. That is the same kind of thing `metadata.controller`
   * already gates on `admin.config` (the field designer, lookup sets and grid
   * views), so it is held to the same bar rather than to the `permits.edit` an
   * ordinary officer uses all day to do their casework.
   *
   * The officer keeps everything that IS their job — lodging, reviewing, approving, issuing, renewing and refusing permits — and loses only the
   * ability to redefine the catalogue underneath it. `admin.config` is the role
   * editor's "System configuration" tick, so granting it is one deliberate act by
   * an administrator rather than a side effect of being able to do the work.
   * ------------------------------------------------------------------------- */
  @Post('types') @RequirePermission('admin.config') saveType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, b); }
  @Post('types/:id/delete') @RequirePermission('admin.config') deleteType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deletePermitType(c, u || null, id); }
  // per-type custom fields
  @Get('types/:id/fields') typeFields(@Council() c: string, @Param('id') id: string) { return this.svc.listTypeFields(c, id); }
  @Post('type-fields') @RequirePermission('admin.config') saveTypeField(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveTypeField(c, u || null, b); }
  @Post('type-fields/:id/delete') @RequirePermission('admin.config') deleteTypeField(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteTypeField(c, u || null, id); }

  // register
  @Get('list') list(@Council() c: string, @Query('q') q?: string, @Query('category') category?: string, @Query('typeId') typeId?: string, @Query('status') status?: string, @Query('scope') scope?: string) {
    return this.svc.listPermits(c, { q, category, typeId, status, scope });
  }
  /* How many permits the same filters really match. The register above returns
     500 and the grid filters THOSE in the browser, so a permit already issued
     over an address could be invisible to the officer about to issue a second
     one. Separate endpoint, called once when the screen opens, so the register
     read is unchanged; see common/register-cap.ts. */
  @Get('list/count') listCount(@Council() c: string, @Query('q') q?: string, @Query('category') category?: string, @Query('typeId') typeId?: string, @Query('status') status?: string, @Query('scope') scope?: string) {
    return this.svc.permitsCount(c, { q, category, typeId, status, scope });
  }
  @Post() savePermit(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePermit(c, u || null, b); }
  @Post(':id/clone') clone(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.clonePermit(c, u || null, id); }

  // lifecycle (declared before the :id catch-all GET)
  @Post('expire-overdue') expireOverdue(@Council() c: string, @ActingUser() u: string | null) { return this.svc.expireOverdue(c, u || null); }
  @Post(':id/lodge') lodge(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.lodge(c, u || null, id); }
  @Post(':id/review') review(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.review(c, u || null, id); }
  @Post(':id/approve') approve(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.approve(c, u || null, id); }
  @Post(':id/issue') issue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.issue(c, u || null, id, b); }
  @Post(':id/renew') renew(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.renew(c, u || null, id, b); }
  @Post(':id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancel(c, u || null, id, b); }
  @Post(':id/refuse') refuse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.refuse(c, u || null, id, b); }
  @Post(':id/delete') deletePermit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deletePermit(c, u || null, id); }

  // fees
  @Post(':id/fees') addFee(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addFee(c, u || null, id, b); }
  @Post('fees/:feeId/pay') payFee(@Council() c: string, @ActingUser() u: string | null, @Param('feeId') feeId: string, @Body() b: any) { return this.svc.markFeePaid(c, u || null, feeId, b || {}); }
  /* What is owing on a permit and what a card would cost for it. The resident's
     Pay screen and the officer's finance panel read the SAME method, so the two
     can never be looking at different numbers. */
  @Get(':id/finance') finance(@Council() c: string, @Param('id') id: string) { return this.svc.permitFinance(c, id); }
  @Post(':id/pay') payByCard(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.takeCardPayment(c, u || null, id, b || {}); }
  @Post('fees/:feeId/remove') removeFee(@Council() c: string, @ActingUser() u: string | null, @Param('feeId') feeId: string) { return this.svc.removeFee(c, u || null, feeId); }
  /* The permit's activity trail. It exists because an applicant can now edit
     their own lodged application, and an assessing officer has to be able to see
     that the words in front of them changed after they first read them. */
  @Get(':id/history') history(@Council() c: string, @Param('id') id: string) { return this.svc.permitHistory(c, id); }
  /* Give a permit payment back. The refund itself is PaymentsService's, the same
     one every other module refunds through; this route is the permit's door to
     it, and what it adds is reopening the fee when the whole payment goes back. */
  @Post(':id/refund') refund(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.refundPayment(c, u || null, id, b || {}); }

  // conditions
  @Post(':id/conditions') addCondition(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addCondition(c, u || null, id, b); }
  @Post('conditions/:condId/remove') removeCondition(@Council() c: string, @ActingUser() u: string | null, @Param('condId') condId: string) { return this.svc.removeCondition(c, u || null, condId); }

  // inspections
  @Post(':id/inspections') saveInspection(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveInspection(c, u || null, id, b); }
  @Post('inspections/:inspId/remove') removeInspection(@Council() c: string, @ActingUser() u: string | null, @Param('inspId') inspId: string) { return this.svc.removeInspection(c, u || null, inspId); }

  // custom fields
  @Post(':id/custom-fields') customFields(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveCustomFields(c, u || null, id, b.customData || b); }

  // detail (catch-all last)
  @Get(':id') get(@Council() c: string, @Param('id') id: string) { return this.svc.getPermit(c, id); }
}
