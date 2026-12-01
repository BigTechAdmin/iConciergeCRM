import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { LeaveService } from './leave.service';
import { OrgService } from './org.service';
import { EstablishmentService } from './establishment.service';

/* =============================================================================
 * LEAVE, AND THE TWO REPORTS THAT HANG OFF THE ORGANISATION STRUCTURE.
 *
 * PERMISSIONS, AND WHY THEY ARE NOT ALL THE SAME.
 *
 * The module tag gives `people.view` to every GET and `people.edit` to every
 * POST, and for most of this that is right: seeing a leave balance is seeing a
 * staff record, and raising a request is editing one.
 *
 * Three are raised deliberately:
 *
 *   setOpening and adjust move a balance by hand. That is the number a council
 *     pays out when somebody leaves, so it is `payroll.approve` — the same bar
 *     as approving a pay run, because it has the same consequence in money.
 *   runAccrual moves EVERY balance at once, so it is `payroll.approve` too.
 *
 * `establishment` and `leaveAnalysis` stay at people.view: they are the
 * reports a director and a manager live in, and putting them behind an edit
 * permission is how a product teaches people to share one login.
 * ===========================================================================*/
@PermModule('people')
@Controller('api/people')
export class LeaveController {
  constructor(
    private readonly leave: LeaveService,
    private readonly est: EstablishmentService,
    private readonly org: OrgService,
  ) {}

  // ---- The two reports ------------------------------------------------------
  /**
   * ESTABLISHMENT: funded positions against filled, by part of the organisation.
   * `asAt` because a position funded out of a one-year grant is establishment
   * this year and not next, and next year's budget is built by asking this
   * question about a future date.
   */
  @Get('establishment') establishment(@Council() c: string, @Query('asAt') asAt?: string, @Query('structureId') structureId?: string) {
    return this.est.establishment(c, { asAt, structureId });
  }

  /** LEAVE ANALYSIS: owed, building up, and taken — rolled up the same tree. */
  @Get('leave/analysis') analysis(
    @Council() c: string,
    @Query('from') from?: string, @Query('to') to?: string,
    @Query('excessiveHours') excessiveHours?: string, @Query('structureId') structureId?: string,
  ) {
    return this.est.leaveAnalysis(c, {
      from, to, structureId,
      excessiveHours: excessiveHours ? Number(excessiveHours) : undefined,
    });
  }

  // ---- Leave itself ---------------------------------------------------------
  @Get('leave/types') types(@Council() c: string) { return this.leave.types(c); }

  @Get('leave/balances/:employeeId') balances(@Council() c: string, @Param('employeeId') id: string) {
    return this.leave.balances(c, id);
  }

  /** The movements behind a balance — the answer to "why is it that number". */
  @Get('leave/movements/:employeeId') movements(@Council() c: string, @Param('employeeId') id: string, @Query('leaveTypeId') t?: string) {
    return this.leave.movements(c, id, t);
  }

  @Get('leave/requests') requests(@Council() c: string, @Query('employeeId') e?: string, @Query('status') s?: string) {
    return this.leave.requests(c, { employeeId: e, status: s });
  }

  @Post('leave/requests') saveRequest(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.leave.saveRequest(c, u || null, b);
  }

  @Post('leave/requests/:id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.leave.decide(c, u || null, id, b);
  }

  @Post('leave/requests/:id/amend') amend(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.leave.amend(c, u || null, id, b || {}); }
  @Get('leave/requests/:id/amendments') amendments(@Council() c: string, @Param('id') id: string) { return this.leave.amendments(c, id); }
  @Get('leave/requests/:id/evidence') evidence(@Council() c: string, @Param('id') id: string) { return this.leave.evidence(c, id); }
  /** The file goes on the employee's personnel file (so its retention and
   *  access are the personnel file's) and is linked to the request. */
  @Post('leave/requests/:id/evidence') async addEvidence(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    const emp = await this.leave.requestOwner(c, id);
    const doc: any = await this.org.addDocument(c, u || null, 'employee', emp, { ...(b || {}), docType: (b && b.docType) || 'Leave evidence' });
    return this.leave.linkEvidence(c, u || null, id, doc.id);
  }
  @Get('leave/calendar') calendar(@Council() c: string, @Query() q: any) { return this.leave.calendar(c, q || {}); }
  @RequirePermission('payroll.approve')
  @Post('leave/types') saveType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.leave.saveType(c, u || null, b || {}); }

  @Post('leave/requests/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.leave.cancel(c, u || null, id, b?.reason);
  }

  // ---- The three that move money ------------------------------------------
  @RequirePermission('payroll.approve')
  @Post('leave/opening') opening(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.leave.setOpening(c, u || null, b);
  }

  @RequirePermission('payroll.approve')
  @Post('leave/adjust') adjust(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.leave.adjust(c, u || null, b);
  }

  @RequirePermission('payroll.approve')
  @Post('leave/accrue') accrue(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.leave.runAccrual(c, u || null, b);
  }

  /* ---- WP08.11: long service leave calculated from service ------------------
     Reading the scheme and a person's position is people.view, like a leave
     balance. Changing the scheme, recognising entitlements and paying out on
     termination move money, so they are payroll.approve; recognising service
     from another council is an HR fact, so people.edit. */
  @Get('leave/projection') projection(@Council() c: string, @Query() q: any) { return this.leave.projection(c, q.employeeId, q.leaveTypeId, q.date); }
  @Get('leave/lsl/scheme') lslScheme(@Council() c: string) { return this.leave.lslScheme(c); }
  @RequirePermission('payroll.approve')
  @Put('leave/lsl/scheme') saveLslScheme(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.leave.saveLslScheme(c, u || null, b || {}); }
  @Get('leave/lsl/liability') lslLiability(@Council() c: string, @Query('asAt') asAt?: string) { return this.leave.lslLiability(c, asAt); }
  @Get('leave/lsl/:employeeId') lslPosition(@Council() c: string, @Param('employeeId') id: string, @Query('asAt') asAt?: string, @Query('reason') reason?: string) { return this.leave.lslPosition(c, id, asAt, reason); }
  @RequirePermission('payroll.approve')
  @Post('leave/lsl/recognise') lslRecognise(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.leave.lslRecognise(c, u || null, b || {}); }
  @RequirePermission('people.edit')
  @Put('leave/lsl/:employeeId/prior-service') lslPrior(@Council() c: string, @ActingUser() u: string | null, @Param('employeeId') id: string, @Body() b: any) { return this.leave.setLslPriorService(c, u || null, id, b || {}); }
  @RequirePermission('payroll.approve')
  @Post('leave/lsl/:employeeId/termination') lslTermination(@Council() c: string, @ActingUser() u: string | null, @Param('employeeId') id: string, @Body() b: any) { return this.leave.lslTermination(c, u || null, id, b || {}); }
}
