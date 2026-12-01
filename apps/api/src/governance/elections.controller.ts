import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { ElectionsService } from './elections.service';

/** Local government elections: the owners and occupiers roll, eligibility
 *  claims and candidate nominations (M06 WP01.31). Reads need governance.view
 *  and changes governance.edit, derived from the module. */
@PermModule('governance')
@Controller('api/governance/elections')
export class ElectionsController {
  constructor(private readonly svc: ElectionsService) {}

  @Get() elections(@Council() c: string) { return this.svc.elections(c); }
  @Put() saveElection(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveElection(c, u || null, b || {}); }
  @Get('claims') claims(@Council() c: string, @Query('status') s?: string) { return this.svc.claims(c, s); }
  @Post('claims') @HttpCode(200) receiveClaim(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.receiveClaim(c, u || null, b || {}); }
  @Post('claims/:id/decide') @HttpCode(200) decideClaim(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideClaim(c, u || null, id, b || {}); }
  @Get(':id/roll') roll(@Council() c: string, @Param('id') id: string) { return this.svc.roll(c, id); }
  @Get(':id/roll.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="owners-and-occupiers-roll.csv"') rollCsv(@Council() c: string, @Param('id') id: string) { return this.svc.rollCsv(c, id); }
  @Get(':id/nominations') nominations(@Council() c: string, @Param('id') id: string) { return this.svc.nominations(c, id); }
  @Get(':id/nominations/summary') summary(@Council() c: string, @Param('id') id: string) { return this.svc.nominationsSummary(c, id); }
  @Post('nominations') @HttpCode(200) receiveNomination(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.receiveNomination(c, u || null, b || {}); }
  @Post('nominations/:id/decide') @HttpCode(200) decideNomination(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideNomination(c, u || null, id, b || {}); }
}
