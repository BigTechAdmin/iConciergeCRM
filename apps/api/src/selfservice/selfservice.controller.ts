import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { SelfServiceService } from './selfservice.service';
import { FieldTimeService } from './field-time.service';
import { PoolVehicleService } from './pool-vehicle.service';
import { PermModule } from '../auth/auth.decorators';

/**
 * "My Workspace" — the employee self-service portal. Deliberately NOT tagged
 * with @PermModule: every route reads only the *acting user's own* data, so it
 * requires nothing more than being signed in (no people.view needed). Staff who
 * cannot see the HR module can still see their own payslips, roster and reviews.
 */
@Controller('api/me')
export class SelfServiceController {
  constructor(private readonly svc: SelfServiceService, private readonly field: FieldTimeService, private readonly pool: PoolVehicleService) {}

  /* Pool vehicles (WP10.22): any member of staff books one for themselves. */
  @Get('pool-vehicles') poolAvailable(@Council() c: string, @Query() q: any) { return this.pool.available(c, q || {}); }
  @Get('pool-vehicles/bookings') poolMine(@Council() c: string, @ActingUser() u: string | null) { return this.pool.mine(c, u || null); }
  @Post('pool-vehicles/bookings') poolBook(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.pool.book(c, u || null, b || {}); }
  @Post('pool-vehicles/bookings/:id/cancel') poolCancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.pool.cancel(c, u || null, id, b || {}); }
  @Post('pool-vehicles/bookings/:id/collect') poolCollect(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.pool.collect(c, u || null, id, b || {}); }
  @Post('pool-vehicles/bookings/:id/return') poolReturn(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.pool.return(c, u || null, id, b || {}); }

  /* Time in the field (WP12.08, WF-C6, WF-C7): the person's own clock and entries. */
  @Get('field/today') fieldToday(@Council() c: string, @ActingUser() u: string | null, @Query() q: any) { return this.field.today(c, u || null, q || {}); }
  @Post('field/clock') fieldClock(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.field.clock(c, u || null, b || {}); }
  @Post('field/entry') fieldEntry(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.field.entry(c, u || null, b || {}); }

  @Get('profile') profile(@Council() c: string, @ActingUser() u: string | null) {
    return this.svc.me(c, u || null);
  }
  @Get('colleagues') colleagues(@Council() c: string, @ActingUser() u: string | null) { return this.svc.meColleagues(c, u || null); }
  @Post('acting') setActing(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.meSetActing(c, u || null, b); }
  @Get('summary') summary(@Council() c: string, @ActingUser() u: string | null) {
    return this.svc.summary(c, u || null);
  }
  @Get('payslips') payslips(@Council() c: string, @ActingUser() u: string | null) {
    return this.svc.payslips(c, u || null);
  }
  @Get('flexi') flexi(@Council() c: string, @ActingUser() u: string | null) { return this.svc.meFlexi(c, u || null); }
  @Get('crew-entries') crewEntries(@Council() c: string, @ActingUser() u: string | null) { return this.svc.meCrewEntries(c, u || null); }
  @Post('timesheet-entries/:id/crew-response') crewResponse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.meCrewResponse(c, u || null, id, b || {}); }
  @Get('leave') leave(@Council() c: string, @ActingUser() u: string | null) { return this.svc.meLeave(c, u || null); }
  @Get('leave/projection') leaveProjection(@Council() c: string, @ActingUser() u: string | null, @Query() q: any) { return this.svc.meLeaveProjection(c, u || null, q || {}); }
  @Post('leave') requestLeave(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.meRequestLeave(c, u || null, b || {}); }
  @Post('leave/:id/withdraw') withdrawLeave(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.meWithdrawLeave(c, u || null, id); }
  /** WF-A8: when pay is calculated in an external payroll, where staff find their payslips. */
  @Get('payslip-portal') payslipPortal(@Council() c: string) { return this.svc.payslipPortal(c); }
  @Get('payslips/:id') payslip(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.payslipDetail(c, u || null, id);
  }
  @Get('forms') forms(@Council() c: string, @ActingUser() u: string | null) {
    return this.svc.forms(c, u || null);
  }
  @Get('reviews') reviews(@Council() c: string, @ActingUser() u: string | null) {
    return this.svc.reviews(c, u || null);
  }

  // ---- My Timesheets (edit your own) ----
  @Get('pay-period') payPeriod(@Council() c: string, @ActingUser() u: string | null, @Query('date') d?: string) { return this.svc.mePayPeriod(c, u || null, d); }
  @Post('pay-period/start') startPeriod(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.meStartPayPeriod(c, u || null, b?.date); }
  @Post('pay-period/submit') submitPeriod(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.meSubmitPayPeriod(c, u || null, b?.date); }
  @Get('timesheets') timesheets(@Council() c: string, @ActingUser() u: string | null) { return this.svc.meTimesheets(c, u || null); }
  @Get('timesheets/:id') timesheet(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.meTimesheet(c, u || null, id); }
  @Post('timesheets') createTimesheet(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.meCreateTimesheet(c, u || null, b); }
  @Post('timesheets/:id/entries') saveEntry(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.meSaveEntry(c, u || null, id, b); }
  @Delete('timesheets/:id/entries/:entryId') deleteEntry(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('entryId') entryId: string) { return this.svc.meDeleteEntry(c, u || null, id, entryId); }
  @Post('timesheets/:id/submit') submitTimesheet(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.meSubmitTimesheet(c, u || null, id); }

  // ---- My Roster (adjust your own draft shifts) ----
  @Get('roster') roster(@Council() c: string, @ActingUser() u: string | null) { return this.svc.meRoster(c, u || null); }
  @Post('roster') saveShift(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.meSaveShift(c, u || null, b); }
  @Delete('roster/:id') deleteShift(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.meDeleteShift(c, u || null, id); }

  // ---- My Forms & Leave ----
  @Get('form-types') formTypes(@Council() c: string) { return this.svc.meFormTypes(c); }
  @Post('forms') submitForm(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.meSubmitForm(c, u || null, b); }
  @Post('forms/:id/withdraw') withdrawForm(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.meWithdrawForm(c, u || null, id); }

  // ---- My Reviews (self-assessment) ----
  @Get('reviews/:id') review(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.meReview(c, u || null, id); }
  @Post('reviews/:id') saveReview(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.meSaveReview(c, u || null, id, b); }
  @Post('reviews/:id/goals') saveGoal(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.meSaveGoal(c, u || null, id, b); }
  @Post('reviews/:id/capabilities') saveCapability(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.meSaveCapability(c, u || null, id, b); }
  @Post('reviews/:id/sign') signReview(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.meSignReview(c, u || null, id); }
}

/** The fleet officer's side of pool vehicles (WP10.22): which plant items are
 *  pool vehicles, and every booking of them. Under the plant module. */
@PermModule('plant')
@Controller('api/pool-vehicles')
export class PoolFleetController {
  constructor(private readonly pool: PoolVehicleService) {}
  @Get('bookings') bookings(@Council() c: string, @Query() q: any) { return this.pool.all(c, q || {}); }
  @Post('vehicles/:id') setPool(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.pool.setPool(c, u || null, id, b || {}); }
}
