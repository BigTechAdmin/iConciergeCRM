import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { AiGovernanceService } from './ai-governance.service';

/** AI governance (ML-44): the AI use register, triage accuracy and where the
 *  provider keeps the data. Administrators only (admin.config). */
@Controller('api/ai/governance')
export class AiGovernanceController {
  constructor(private readonly svc: AiGovernanceService) {}
  @RequirePermission('admin.config') @Get() register(@Council() c: string) { return this.svc.register(c); }
  @RequirePermission('admin.config') @Get('triage-accuracy') accuracy(@Council() c: string, @Query('days') d?: string) { return this.svc.triageAccuracy(c, Number(d) || 90); }
  @RequirePermission('admin.config') @Post('uses/:feature/review') @HttpCode(200)
  review(@Council() c: string, @ActingUser() u: string | null, @Param('feature') f: string, @Body() b: any) { return this.svc.saveReview(c, u || null, f, b || {}); }
  @RequirePermission('admin.config') @Put('residency') residency(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveResidency(c, u || null, b || {}); }
}
