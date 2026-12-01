import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CostAllocationService } from './cost-allocation.service';
import { PermModule } from '../auth/auth.decorators';

@PermModule('finance')
@Controller('api/cost-allocation')
export class CostAllocationController {
  constructor(private readonly svc: CostAllocationService) {}

  // drivers
  @Get('drivers') drivers(@Council() c: string) { return this.svc.listDrivers(c); }
  @Post('drivers') saveDriver(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveDriver(c, u || null, b); }
  @Delete('drivers/:id') delDriver(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteDriver(c, u || null, id); }
  @Get('drivers/:id/values') driverValues(@Council() c: string, @Param('id') id: string, @Query('yearId') yearId?: string) { return this.svc.driverValues(c, id, yearId); }
  @Post('drivers/:id/values') saveValues(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveDriverValues(c, u || null, { ...b, costDriverId: id }); }

  // groups
  @Get('groups') groups(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.listGroups(c, yearId); }
  @Post('groups') saveGroup(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveGroup(c, u || null, b); }
  @Delete('groups/:id') delGroup(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteGroup(c, u || null, id); }

  // preview + run
  @Get('preview') preview(@Council() c: string, @Query('yearId') yearId?: string, @Query('groupId') groupId?: string) { return this.svc.preview(c, yearId, groupId); }
  @Post('run') run(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.run(c, u || null, b || {}); }
  @Get('runs') runs(@Council() c: string) { return this.svc.listRuns(c); }
  /* How many allocation runs the council has actually posted. The register above
     returns 200 newest-first, which is sixteen years of monthly runs — plenty
     until it is a council in year seventeen looking for the run behind an
     allocation somebody is querying in an old set of accounts, which is precisely
     the run that has fallen off the end. Separate endpoint, once per screen open;
     see common/register-cap.ts. */
  @Get('runs/count') runsCount(@Council() c: string) { return this.svc.runsCount(c); }
  @Get('runs/:id') runDetail(@Council() c: string, @Param('id') id: string) { return this.svc.runDetail(c, id); }
  @Get('summary') summary(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.summary(c, yearId); }
}
