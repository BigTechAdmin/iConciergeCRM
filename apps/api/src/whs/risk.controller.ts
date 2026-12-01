import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { RiskService } from './risk.service';

/** The organisational and operational risk register (WP09.03). It sits with
 *  WHS under People & Payroll, so the people module governs it: anyone who can
 *  read People can read it, and changing it needs people.edit. */
@PermModule('people')
@Controller('api/risks')
export class RiskController {
  constructor(private readonly svc: RiskService) {}
  @Get() list(@Council() c: string, @Query() q: any) { return this.svc.list(c, q || {}); }
  @Get('matrix') matrix(@Council() c: string, @Query() q: any) { return this.svc.matrix(c, q || {}); }
  @Get('owners') owners(@Council() c: string) { return this.svc.owners(c); }
  @Get('appetite') appetite(@Council() c: string) { return this.svc.appetite(c); }
  @Post('appetite') saveAppetite(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveAppetite(c, u || null, b || {}); }
  @Post('treatments/:tid') updateTreatment(@Council() c: string, @ActingUser() u: string | null, @Param('tid') tid: string, @Body() b: any) { return this.svc.updateTreatment(c, u || null, tid, b || {}); }
  @Get(':id') get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }
  @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b || {}); }
  @Post(':id/treatments') addTreatment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addTreatment(c, u || null, id, b || {}); }
  @Post(':id/review') review(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.review(c, u || null, id, b || {}); }
  @Post(':id/close') close(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.close(c, u || null, id, b || {}); }
  @Post(':id/reopen') reopen(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.reopen(c, u || null, id, b || {}); }
}
