import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { FireSafetyService } from './firesafety.service';

/**
 * Annual fire safety statements. The same module switch and the same permissions
 * as the pool register, because both halves are a document an owner has to
 * produce and a clock the council keeps.
 *
 * =============================================================================
 * WHICH PERMISSION DOES WHAT ON THIS HALF
 * =============================================================================
 *   poolfire.view / .edit / .delete   the register, adding a building, keeping
 *                                     the schedule, RECEIVING a statement,
 *                                     returning one, charging the fee, linking
 *                                     the order. Logging what arrived is an
 *                                     ordinary write, deliberately: a council
 *                                     that could not log a defective statement
 *                                     would have no record that the owner
 *                                     lodged anything.
 *
 *   poolfire.certify  ACCEPT a statement. The same permission that issues a pool
 *                     certificate, and for the same reason: accepting one is the
 *                     council saying this building is certified for another
 *                     year, and it is the only act in this half that moves the
 *                     clock.
 *
 *   poolfire.config   the settings, shared with the pool register.
 *
 * `poolfire.exempt` does nothing here. There is no exemption from giving a fire
 * safety statement: a building either has a schedule or it does not, and a
 * building that does not is recorded as having no schedule rather than exempted
 * from one.
 */
@Controller('api/fire-safety')
@PermModule('poolfire')
export class FireSafetyController {
  constructor(private readonly svc: FireSafetyService) {}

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

  // ---- A statement, addressed by its own id ------------------------------
  @Get('statements/:id')
  statement(@Council() c: string, @Param('id') id: string) { return this.svc.statement(c, id); }

  /** Run the checks again without accepting. The same code that runs on the way
   *  in, so the list cannot differ between the two. */
  @Get('statements/:id/check')
  recheck(@Council() c: string, @Param('id') id: string) { return this.svc.recheck(c, id); }

  @Post('statements/:id/accept') @RequirePermission('poolfire.certify')
  accept(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
         @Param('id') id: string, @Body() b: any) {
    return this.svc.accept(c, u, this.who(me), id, b);
  }

  /** Returned to the owner, with the reason, and THE DUE DATE DOES NOT MOVE. */
  @Post('statements/:id/return')
  returnStatement(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                  @Param('id') id: string, @Body() b: any) {
    return this.svc.returnStatement(c, u, this.who(me), id, b);
  }

  @Post('statements/:id/order')
  linkOrder(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
            @Param('id') id: string, @Body() b: any) {
    return this.svc.linkOrder(c, u, this.who(me), id, b);
  }

  @Post('statements/:id/penalty-notice')
  linkNotice(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
             @Param('id') id: string, @Body() b: any) {
    return this.svc.linkNotice(c, u, this.who(me), id, b);
  }

  @Post('statements/:id/charge')
  chargeStatement(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                  @Param('id') id: string, @Body() b: any) {
    return this.svc.chargeStatement(c, u, this.who(me), id, b);
  }

  // ---- A measure on a schedule, addressed by its own id ------------------
  @Delete('measures/:id')
  removeMeasure(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                @Param('id') id: string) {
    return this.svc.removeMeasure(c, u, this.who(me), id);
  }

  @Get('for-property/:propertyId')
  forProperty(@Council() c: string, @Param('propertyId') p: string) { return this.svc.forProperty(c, p); }

  // ---- One building -------------------------------------------------------
  @Post()
  create(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.create(c, u, this.who(me), b);
  }

  @Get(':id')
  get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }

  /** The current schedule, which is the request this register receives most
   *  often: from a purchaser, a strata manager, or a practitioner about to
   *  carry out an assessment. */
  @Get(':id/schedule')
  schedule(@Council() c: string, @Param('id') id: string) { return this.svc.schedule(c, id); }

  @Put(':id')
  update(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
         @Param('id') id: string, @Body() b: any) {
    return this.svc.update(c, u, this.who(me), id, b);
  }

  @Post(':id/measures')
  saveMeasure(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
              @Param('id') id: string, @Body() b: any) {
    return this.svc.saveMeasure(c, u, this.who(me), id, b);
  }

  /** Log what arrived, whatever is wrong with it. Accepting it is a different
   *  act and a different permission. */
  @Post(':id/statements')
  receive(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
          @Param('id') id: string, @Body() b: any) {
    return this.svc.receive(c, u, this.who(me), id, b);
  }
}
