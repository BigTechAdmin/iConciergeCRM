import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, PermScope, RequirePermission } from '../auth/auth.decorators';
import { CollectionsService } from './collections.service';

/**
 * Sundry-debtor collections. On `@PermModule('finance')`, the same switch as the
 * ledger it works over, because collections is not a module a council buys
 * separately: it is what the accounts receivable team does on a Tuesday.
 *
 * =============================================================================
 * THE LADDER PLUS THREE, AND TWO OF THE THREE ARE SEPARATIONS OF AUTHORITY
 * =============================================================================
 *   finance.view / .edit    DERIVED from @PermModule. A revenue officer on these
 *                           reads the chase register, records that a debtor has
 *                           ASKED for an arrangement, raises and answers a query
 *                           on an invoice, puts a debtor on hold and takes the
 *                           hold off. That is a full day's work at the counter.
 *
 *   finance.dunning         RUN THE LADDER. One button that writes to every
 *                           overdue debtor in the area. It is the act that
 *                           generates the week's complaints and at every council
 *                           it is done by somebody who was told to do it.
 *                           Referring a debt for recovery is on the same
 *                           permission, because it is the end of the same ladder
 *                           and it costs the council money.
 *
 *   finance.arrangement     DECIDE an arrangement. Agreeing to take fifty
 *                           dollars a fortnight on a four thousand dollar debt
 *                           is a decision not to collect it now, and it is a
 *                           delegation a council makes by name. Breaking one is
 *                           on the same permission for the mirror reason: it is
 *                           the decision that puts somebody back on the ladder.
 *
 *   finance.config          The ladder itself and the settings. Changing the day
 *                           the final notice goes out changes what happens to
 *                           every debtor in the area.
 *
 * None of the four is granted by the install. A council decides who holds them
 * on the Users screen.
 */
@Controller('api/collections')
@PermModule('finance')
/* Debtors belong to Financials (the switch), and their read and process
   permissions are receivables.*, which follow finance.* until a council
   sets a role's receivables access on its own (WP04.05). */
@PermScope('receivables')
export class CollectionsController {
  constructor(private readonly svc: CollectionsService) {}

  private who(me: any): string | null {
    return me?.displayName || me?.username || null;
  }

  // ---- The register and the work -----------------------------------------
  @Get('register')
  register(@Council() c: string, @Query() q: any) { return this.svc.register(c, q); }

  @Get('summary')
  summary(@Council() c: string) { return this.svc.summary(c); }

  @Get('worklist')
  worklist(@Council() c: string) { return this.svc.worklist(c); }

  @Get('for-debtor/:debtorId')
  forDebtor(@Council() c: string, @Param('debtorId') id: string) { return this.svc.forDebtor(c, id); }

  // ---- The settings and the ladder ---------------------------------------
  @Get('settings')
  settings(@Council() c: string) { return this.svc.settings(c); }

  @Put('settings') @RequirePermission('finance.config')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveSettings(c, u, b);
  }

  @Get('stages')
  stages(@Council() c: string, @Query() q: any) { return this.svc.stages(c, q); }

  @Post('stages') @RequirePermission('finance.config')
  saveStage(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveStage(c, u, b);
  }

  @Delete('stages/:id') @RequirePermission('finance.config')
  removeStage(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.removeStage(c, u, id);
  }

  // ---- Arrangements -------------------------------------------------------
  @Get('arrangements')
  arrangements(@Council() c: string, @Query() q: any) { return this.svc.arrangements(c, q); }

  @Get('arrangements/:id')
  arrangement(@Council() c: string, @Param('id') id: string) { return this.svc.arrangement(c, id); }

  /** Recording that somebody asked is ordinary counter work. Deciding is not. */
  @Post('debtors/:debtorId/arrangements')
  requestArrangement(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                     @Param('debtorId') id: string, @Body() b: any) {
    return this.svc.requestArrangement(c, u, this.who(me), id, b);
  }

  @Post('arrangements/:id/decide') @RequirePermission('finance.arrangement')
  decideArrangement(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                    @Param('id') id: string, @Body() b: any) {
    return this.svc.decideArrangement(c, u, this.who(me), id, b);
  }

  @Post('arrangements/:id/break') @RequirePermission('finance.arrangement')
  breakArrangement(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                   @Param('id') id: string, @Body() b: any) {
    return this.svc.breakArrangement(c, u, this.who(me), id, b);
  }

  @Post('arrangements/:id/cancel') @RequirePermission('finance.arrangement')
  cancelArrangement(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                    @Param('id') id: string, @Body() b: any) {
    return this.svc.cancelArrangement(c, u, this.who(me), id, b);
  }

  // ---- Queries on an invoice ---------------------------------------------
  @Get('queries')
  queries(@Council() c: string, @Query() q: any) { return this.svc.queries(c, q); }

  @Post('invoices/:invoiceId/queries')
  raiseQuery(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
             @Param('invoiceId') id: string, @Body() b: any) {
    return this.svc.raiseQuery(c, u, this.who(me), id, b);
  }

  @Post('queries/:id/answer')
  answerQuery(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
              @Param('id') id: string, @Body() b: any) {
    return this.svc.answerQuery(c, u, this.who(me), id, b);
  }

  @Post('queries/:id/withdraw')
  withdrawQuery(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                @Param('id') id: string, @Body() b: any) {
    return this.svc.withdrawQuery(c, u, this.who(me), id, b);
  }

  // ---- Holds, and the end of the ladder ----------------------------------
  @Post('debtors/:debtorId/hold')
  hold(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
       @Param('debtorId') id: string, @Body() b: any) {
    return this.svc.hold(c, u, this.who(me), id, b);
  }

  @Delete('debtors/:debtorId/hold')
  release(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
          @Param('debtorId') id: string, @Body() b: any) {
    return this.svc.release(c, u, this.who(me), id, b);
  }

  /** On the dunning permission: it is the last step of the same ladder, and it
   *  commits the council to a cost. */
  @Post('debtors/:debtorId/refer') @RequirePermission('finance.dunning')
  refer(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
        @Param('debtorId') id: string, @Body() b: any) {
    return this.svc.refer(c, u, this.who(me), id, b);
  }
}
