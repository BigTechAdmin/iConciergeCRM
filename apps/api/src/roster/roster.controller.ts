import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { RosterService } from './roster.service';
import { RosterPlanningService } from './roster-planning.service';

@PermModule('people')
@Controller('api/roster')
export class RosterController {
  constructor(private readonly svc: RosterService, private readonly plan: RosterPlanningService) {}

  /** The roster grid for a week (Mon–Sun), grouped by employee, with coverage. */
  @Get('week') week(@Council() c: string, @Query('weekStart') weekStart?: string, @Query('unitId') unitId?: string) {
    return this.svc.week(c, { weekStart, unitId });
  }
  @Post('shifts') saveShift(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveShift(c, u || null, b);
  }
  @Delete('shifts/:id') deleteShift(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.deleteShift(c, u || null, id);
  }
  @Post('publish') publish(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.publishWeek(c, u || null, b?.weekStart, b?.unitId);
  }
  /* WP09.01: recurring patterns, availability, break rules and the checks. */
  @Get('patterns') patterns(@Council() c: string) { return this.plan.patterns(c); }
  @Post('patterns') savePattern(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.plan.savePattern(c, u || null, b || {}); }
  @Post('patterns/:id/apply') applyPattern(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.plan.applyPattern(c, u || null, id, b || {}); }
  @Get('availability') availability(@Council() c: string, @Query('employeeId') e?: string) { return this.plan.availability(c, { employeeId: e }); }
  @Post('availability') saveAvailability(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.plan.saveAvailability(c, u || null, b || {}); }
  @Delete('availability/:id') removeAvailability(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.plan.removeAvailability(c, u || null, id); }
  @Get('rules') rules(@Council() c: string) { return this.plan.rules(c); }
  @Post('rules/:code') saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.plan.saveRule(c, u || null, code, b || {}); }
  @Get('checks') checks(@Council() c: string, @Query('weekStart') w?: string, @Query('unitId') unitId?: string) { return this.plan.checkWeek(c, { weekStart: w, unitId }); }
  /** The acting user's own published shifts (self-service). */
  @Get('my-shifts') myShifts(@Council() c: string, @ActingUser() u: string | null, @Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.myShifts(c, u || null, { from, to });
  }
}
