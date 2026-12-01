import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { AssessmentExtrasService } from './assessment-extras.service';

/** Interest holds, splitting an assessment, linked assessments and part of the
 *  land exempt (the Lockhart demonstration, 12 November). */
@PermModule('rates')
@Controller('api/rates')
export class AssessmentExtrasController {
  constructor(private readonly svc: AssessmentExtrasService) {}
  /* Build 46 (demo R1): assessment and property number formats. */
  @Get('number-formats') numberFormats(@Council() c: string) { return this.svc.numberFormats(c); }
  @Post('number-formats/:code') @HttpCode(200) @RequirePermission('rates.config') saveNumberFormat(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveNumberFormat(c, u || null, code, b || {}); }
  @Get('number-formats/:code/check') checkNumber(@Council() c: string, @Param('code') code: string, @Query('value') value: string) { return this.svc.checkNumber(c, code, value); }

  @Get('interest-holds') holds(@Council() c: string, @Query('assessmentId') a?: string) { return this.svc.holds(c, a || undefined); }
  @Post('interest-holds') @HttpCode(200) @RequirePermission('rates.writeoff') addHold(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.addHold(c, u || null, b || {}); }
  @Post('interest-holds/:id/cancel') @HttpCode(200) @RequirePermission('rates.writeoff') cancelHold(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancelHold(c, u || null, id); }

  @Get('assessments/:id/part-exempt') partExempt(@Council() c: string, @Param('id') id: string) { return this.svc.partExempt(c, id); }
  @Put('assessments/:id/part-exempt') @RequirePermission('rates.levy') setPartExempt(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setPartExempt(c, u || null, id, b || {}); }

  @Get('assessments/:id/split') splitPreview(@Council() c: string, @Param('id') id: string) { return this.svc.splitPreview(c, id); }
  @Post('assessments/:id/split') @HttpCode(200) @RequirePermission('rates.levy') split(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.split(c, u || null, id, b || {}); }

  @Get('assessment-groups') groups(@Council() c: string) { return this.svc.groups(c); }
  @Get('assessment-groups/for/:assessmentId') groupFor(@Council() c: string, @Param('assessmentId') a: string) { return this.svc.groupFor(c, a).then((g) => g || { none: true }); }
  @Get('assessment-groups/:id') group(@Council() c: string, @Param('id') id: string) { return this.svc.group(c, id); }
  @Post('assessment-groups') @HttpCode(200) @RequirePermission('rates.receipt') saveGroup(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveGroup(c, u || null, b || {}); }
  @Delete('assessment-groups/:id') @RequirePermission('rates.receipt') deleteGroup(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteGroup(c, u || null, id); }
  @Post('assessment-groups/:id/plan') @HttpCode(200) planPay(@Council() c: string, @Param('id') id: string, @Body() b: any) { return this.svc.planGroupPayment(c, id, b?.amount); }
  @Post('assessment-groups/:id/pay') @HttpCode(200) @RequirePermission('rates.receipt') pay(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.payGroup(c, u || null, id, b || {}); }
}
