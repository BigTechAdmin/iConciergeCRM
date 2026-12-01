import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { PoolsService } from './pools.service';

/**
 * Swimming pool barriers. Gated `@PermModule('poolfire')`, the same switch the
 * fire safety register is on, because both halves are a document an owner has to
 * produce and a clock the council keeps.
 *
 * =============================================================================
 * THE LADDER PLUS THREE, AND TWO OF THE THREE ARE SEPARATIONS
 * =============================================================================
 *   poolfire.view / .edit / .delete   DERIVED from @PermModule for every route
 *                                     that is an ordinary read or write: the
 *                                     register, adding a pool, recording an
 *                                     inspection and what did not comply,
 *                                     taking the fee, linking the order.
 *
 *   poolfire.certify  ISSUE A CERTIFICATE OF COMPLIANCE, and void one. The Act
 *                     has a council inspection carried out by an AUTHORISED
 *                     officer, and a certificate saying a child cannot get into
 *                     a pool is the single most consequential record in this
 *                     module. An officer can inspect all day and write up what
 *                     they found; issuing the instrument is a different act.
 *
 *   poolfire.exempt   GRANT AN EXEMPTION from the barrier requirements, or take
 *                     one away. Not a tier above certify: it is the one
 *                     decision here that says a pool may lawfully stay as it is,
 *                     it is the decision a coroner reads, and at most councils
 *                     it is made by a manager or by resolution rather than by
 *                     the officer standing at the fence.
 *
 *   poolfire.config   The classes, the settings, and CONFIRMING a class against
 *                     the council's own adopted programme.
 *
 * An inspector holds view and edit and can do a full day's work: find pools,
 * inspect them, write the notice of non-compliance with the steps required,
 * charge the fee and raise the order in Orders & Notices. They cannot certify a
 * pool and they cannot exempt one.
 */
@Controller('api/pools')
@PermModule('poolfire')
export class PoolsController {
  constructor(private readonly svc: PoolsService) {}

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

  /** The figures the annual report carries, counted off CONFIRMED classes
   *  alone. Prepared, never lodged: nothing here talks to another agency. */
  @Get('annual-return')
  annualReturn(@Council() c: string, @Query('year') year?: string) { return this.svc.annualReturn(c, year); }

  // ---- The settings, shared with the fire safety register ----------------
  @Get('settings')
  settings(@Council() c: string) { return this.svc.settings(c); }

  @Put('settings') @RequirePermission('poolfire.config')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveSettings(c, u, b);
  }

  // ---- The classes -------------------------------------------------------
  // Declared BEFORE `:id`, or `/classes` would be read as a pool id.
  @Get('classes')
  classes(@Council() c: string, @Query() q: any) { return this.svc.classes(c, q); }

  @Post('classes') @RequirePermission('poolfire.config')
  saveClass(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.saveClass(c, u, this.who(me), b);
  }

  /** The one tick that makes a class one the Act requires, and the only thing
   *  it gates is the annual report figures. */
  @Post('classes/:id/confirm') @RequirePermission('poolfire.config')
  confirmClass(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
               @Param('id') id: string) {
    return this.svc.confirmClass(c, u, this.who(me), id);
  }

  // ---- An inspection, addressed by its own id ----------------------------
  @Get('inspections/:id')
  inspection(@Council() c: string, @Param('id') id: string) { return this.svc.inspection(c, id); }

  @Post('inspections/:id/defects')
  addDefect(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
            @Param('id') id: string, @Body() b: any) {
    return this.svc.addDefect(c, u, this.who(me), id, b);
  }

  @Post('inspections/:id/certificate') @RequirePermission('poolfire.certify')
  issueCertificate(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                   @Param('id') id: string) {
    return this.svc.issueCertificate(c, u, this.who(me), id);
  }

  /** A direction under the Act invalidates a certificate, and that is not an
   *  expiry: the reason is required and kept in the council's words. */
  @Delete('inspections/:id/certificate') @RequirePermission('poolfire.certify')
  voidCertificate(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                  @Param('id') id: string, @Body() b: any) {
    return this.svc.voidCertificate(c, u, this.who(me), id, b);
  }

  @Post('inspections/:id/order')
  linkOrder(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
            @Param('id') id: string, @Body() b: any) {
    return this.svc.linkOrder(c, u, this.who(me), id, b);
  }

  @Post('inspections/:id/penalty-notice')
  linkNotice(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
             @Param('id') id: string, @Body() b: any) {
    return this.svc.linkNotice(c, u, this.who(me), id, b);
  }

  @Post('inspections/:id/charge')
  chargeInspection(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                   @Param('id') id: string, @Body() b: any) {
    return this.svc.chargeInspection(c, u, this.who(me), id, b);
  }

  // ---- A matter on a notice, addressed by its own id ---------------------
  @Delete('defects/:id')
  removeDefect(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
               @Param('id') id: string) {
    return this.svc.removeDefect(c, u, this.who(me), id);
  }

  /** The owner says it is fixed. It does NOT make the pool compliant: only an
   *  inspection does that, because the point of a barrier is that somebody
   *  stood at it and tried the gate. */
  @Post('defects/:id/rectify')
  rectifyDefect(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                @Param('id') id: string, @Body() b: any) {
    return this.svc.rectifyDefect(c, u, this.who(me), id, b);
  }

  @Get('for-property/:propertyId')
  forProperty(@Council() c: string, @Param('propertyId') p: string) { return this.svc.forProperty(c, p); }

  // ---- One pool -----------------------------------------------------------
  @Post()
  create(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.create(c, u, this.who(me), b);
  }

  /* A bare `:id` GET is last among the reads, and every write below names its
     own sub-path, so nothing here can swallow a word like "classes". */
  @Get(':id')
  get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }

  /** Can the property be sold or leased? Its own route because it is its own
   *  question, and because the answer is NOT simply "is there a certificate". */
  @Get(':id/sale-check')
  saleCheck(@Council() c: string, @Param('id') id: string) { return this.svc.saleCheck(c, id); }

  @Put(':id')
  update(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
         @Param('id') id: string, @Body() b: any) {
    return this.svc.update(c, u, this.who(me), id, b);
  }

  @Post(':id/inspections')
  inspect(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
          @Param('id') id: string, @Body() b: any) {
    return this.svc.inspect(c, u, this.who(me), id, b);
  }

  @Post(':id/exemption') @RequirePermission('poolfire.exempt')
  grantExemption(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                 @Param('id') id: string, @Body() b: any) {
    return this.svc.grantExemption(c, u, this.who(me), id, b);
  }

  @Delete(':id/exemption') @RequirePermission('poolfire.exempt')
  revokeExemption(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                  @Param('id') id: string, @Body() b: any) {
    return this.svc.revokeExemption(c, u, this.who(me), id, b);
  }
}
