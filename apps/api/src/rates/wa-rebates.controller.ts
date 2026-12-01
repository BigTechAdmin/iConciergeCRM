import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { WaRebatesService } from './wa-rebates.service';
import { WaDefermentsService } from './wa-deferments.service';

/** WA pensioner and senior rebates, and the claim to the State (M06 WP01.03, WP01.04).
 *  A concession changes what a ratepayer is billed and a claim asks the State for
 *  money, so both are rates configuration rather than everyday rates editing. */
@PermModule('rates')
@Controller('api/rates/wa-rebates')
export class WaRebatesController {
  constructor(private readonly svc: WaRebatesService, private readonly deferments: WaDefermentsService) {}

  @Get('concessions') concessions(@Council() c: string, @Query('yearId') y?: string) { return this.svc.concessions(c, y); }
  @Put('concessions/:assessmentId') @RequirePermission('rates.config')
  saveConcession(@Council() c: string, @ActingUser() u: string | null, @Param('assessmentId') id: string, @Body() b: any) { return this.svc.saveConcession(c, u || null, id, b || {}); }
  @Get('claims') register(@Council() c: string, @Query('yearId') y?: string) { return this.svc.register(c, y); }
  @Post('claims') @RequirePermission('rates.config')
  create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createClaim(c, u || null, b || {}); }
  @Post('claims/:id/lodge') @HttpCode(200) @RequirePermission('rates.config')
  lodge(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.lodge(c, u || null, id); }
  @Get('claims/:id/file') file(@Council() c: string, @Param('id') id: string) { return this.svc.claimFile(c, id); }
  @Post('claims/:id/response') @HttpCode(200) @RequirePermission('rates.config')
  response(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.importResponse(c, u || null, id, b || {}); }
  @Post('lines/:id/correct') @HttpCode(200) @RequirePermission('rates.config')
  correct(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.correctLine(c, u || null, id, b || {}); }

  /* Pensioner deferments (WP01.08, WP01.18, WP01.22, WP01.23). Deferring or
     bringing rates back moves money on a ratepayer's account. */
  @Get('deferments/report') defermentReport(@Council() c: string, @Query('yearId') y?: string) { return this.deferments.report(c, y); }
  @Get('deferments/:assessmentId') deferment(@Council() c: string, @Param('assessmentId') id: string) { return this.deferments.get(c, id); }
  @Post('deferments/:assessmentId/defer') @HttpCode(200) @RequirePermission('rates.config')
  defer(@Council() c: string, @ActingUser() u: string | null, @Param('assessmentId') id: string, @Body() b: any) { return this.deferments.defer(c, u || null, id, b || {}); }
  @Post('deferments/:assessmentId/reinstate') @HttpCode(200) @RequirePermission('rates.config')
  reinstate(@Council() c: string, @ActingUser() u: string | null, @Param('assessmentId') id: string, @Body() b: any) { return this.deferments.reinstate(c, u || null, id, b || {}); }
}
