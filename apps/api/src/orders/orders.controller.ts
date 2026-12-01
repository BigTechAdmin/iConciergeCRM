import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { OrdersService } from './orders.service';

/**
 * Regulatory orders and notices. Gated `@PermModule('orders')`, its own module
 * switch, because a council that has not switched it on is a council whose
 * orders live in a filing cabinet and nothing here should pretend otherwise.
 *
 * =============================================================================
 * THE LADDER PLUS THREE, AND EACH OF THE THREE IS A DELEGATION
 * =============================================================================
 *   orders.view / .edit / .delete   DERIVED from @PermModule for every route
 *                                   that is an ordinary read or write: the
 *                                   register, opening a matter, serving the
 *                                   notice of intention, recording a
 *                                   representation, recording service, and
 *                                   recording an inspection.
 *
 *   orders.give    GIVE THE ORDER, decide on representations, extend the
 *                  period, revoke it, withdraw the notice, and record the
 *                  appeal. The statutory decision, delegated by name under the
 *                  council's instrument of delegation. An officer who inspects
 *                  premises and writes up what they found does not thereby hold
 *                  the authority to compel somebody to do something about it.
 *
 *   orders.work    Record work the council carried out and raise the charge
 *                  that recovers it. Separate because it commits the council to
 *                  spending money and then billing a resident for it, which is
 *                  a different authority again.
 *
 *   orders.config  The catalogue and the settings. CONFIRMING A CATALOGUE ROW
 *                  is here, because saying what the council's power is under an
 *                  Act is not an ordinary edit.
 *
 * An inspector holds view and edit and can do a full day's work: open matters,
 * serve notices, take representations over the counter, record service and
 * record what they found. They cannot give the order.
 */
@Controller('api/orders')
@PermModule('orders')
export class OrdersController {
  constructor(private readonly svc: OrdersService) {}

  private who(me: any): string | null {
    return me?.displayName || me?.username || null;
  }

  // ---- The register -------------------------------------------------------
  @Get()
  list(@Council() c: string, @Query() q: any) { return this.svc.list(c, q); }

  @Get('summary')
  summary(@Council() c: string) { return this.svc.summary(c); }

  @Get('worklist')
  worklist(@Council() c: string) { return this.svc.worklist(c); }

  @Get('settings')
  settings(@Council() c: string) { return this.svc.settings(c); }

  @Put('settings') @RequirePermission('orders.config')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveSettings(c, u, b);
  }

  // ---- The catalogue ------------------------------------------------------
  // Declared BEFORE `:id`, or `/types` would be read as an order id.
  @Get('types')
  types(@Council() c: string, @Query() q: any) { return this.svc.types(c, q); }

  @Post('types') @RequirePermission('orders.config')
  saveType(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.saveType(c, u, this.who(me), b);
  }

  /** The one tick that lets an order be given under this provision. */
  @Post('types/:id/confirm') @RequirePermission('orders.config')
  confirmType(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
              @Param('id') id: string) {
    return this.svc.confirmType(c, u, this.who(me), id);
  }

  // ---- Representations and work, addressed by their own ids ---------------
  @Post('representations/:id/consider') @RequirePermission('orders.edit')
  considerRepresentation(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                         @Param('id') id: string, @Body() b: any) {
    return this.svc.considerRepresentation(c, u, this.who(me), id, b);
  }

  @Post('work/:id/charge') @RequirePermission('orders.work')
  raiseWorkCharge(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                  @Param('id') id: string, @Body() b: any) {
    return this.svc.raiseWorkCharge(c, u, this.who(me), id, b);
  }

  @Delete('service/:id') @RequirePermission('orders.edit')
  removeService(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                @Param('id') id: string) {
    return this.svc.removeService(c, u, this.who(me), id);
  }

  @Get('for-property/:propertyId')
  forProperty(@Council() c: string, @Param('propertyId') p: string) { return this.svc.forProperty(c, p); }

  // ---- One matter ---------------------------------------------------------
  @Post()
  open(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.open(c, u, this.who(me), b);
  }

  /* A bare `:id` GET is last among the reads, and every write below names its
     own sub-path, so nothing here can swallow a word like "types". */
  @Get(':id')
  get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }

  @Put(':id')
  update(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
         @Param('id') id: string, @Body() b: any) {
    return this.svc.update(c, u, this.who(me), id, b);
  }

  // ---- The notice of intention, and what the person says ------------------
  @Post(':id/intention')
  serveIntention(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                 @Param('id') id: string, @Body() b: any) {
    return this.svc.serveIntention(c, u, this.who(me), id, b);
  }

  @Post(':id/extend-representations')
  extendRepresentations(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                        @Param('id') id: string, @Body() b: any) {
    return this.svc.extendRepresentations(c, u, this.who(me), id, b);
  }

  @Post(':id/representations')
  addRepresentation(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                    @Param('id') id: string, @Body() b: any) {
    return this.svc.addRepresentation(c, u, this.who(me), id, b);
  }

  /** The decision the Act contemplates: as proposed, modified, or not at all. */
  @Post(':id/decide') @RequirePermission('orders.give')
  decide(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
         @Param('id') id: string, @Body() b: any) {
    return this.svc.decideRepresentations(c, u, this.who(me), id, b);
  }

  // ---- The statutory decisions -------------------------------------------
  @Post(':id/give') @RequirePermission('orders.give')
  give(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
       @Param('id') id: string, @Body() b: any) {
    return this.svc.give(c, u, this.who(me), id, b);
  }

  @Post(':id/extend') @RequirePermission('orders.give')
  extend(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
         @Param('id') id: string, @Body() b: any) {
    return this.svc.extend(c, u, this.who(me), id, b);
  }

  @Post(':id/withdraw') @RequirePermission('orders.give')
  withdraw(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
           @Param('id') id: string, @Body() b: any) {
    return this.svc.withdraw(c, u, this.who(me), id, b);
  }

  @Post(':id/revoke') @RequirePermission('orders.give')
  revoke(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
         @Param('id') id: string, @Body() b: any) {
    return this.svc.revoke(c, u, this.who(me), id, b);
  }

  @Post(':id/appeal') @RequirePermission('orders.give')
  appeal(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
         @Param('id') id: string, @Body() b: any) {
    return this.svc.recordAppeal(c, u, this.who(me), id, b);
  }

  // ---- Service, inspection, and the work the council did -----------------
  @Post(':id/service')
  recordService(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                @Param('id') id: string, @Body() b: any) {
    return this.svc.recordService(c, u, this.who(me), id, b);
  }

  @Post(':id/inspections')
  addInspection(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                @Param('id') id: string, @Body() b: any) {
    return this.svc.addInspection(c, u, this.who(me), id, b);
  }

  @Post(':id/work') @RequirePermission('orders.work')
  recordWork(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
             @Param('id') id: string, @Body() b: any) {
    return this.svc.recordWork(c, u, this.who(me), id, b);
  }

  /** The penalty notice that followed, recorded by its number. Issued in
   *  Penalty Notices, never from here. */
  @Post(':id/penalty-notice')
  linkInfringement(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                   @Param('id') id: string, @Body() b: any) {
    return this.svc.linkInfringement(c, u, this.who(me), id, b);
  }
}
