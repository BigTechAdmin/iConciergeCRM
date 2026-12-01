import { Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { RecoveryScheduleService } from './recovery-schedule.service';

/** Debt recovery on a schedule (M06 WP01.02). Seeing who is due is rates.view;
 *  changing the rules is rates configuration; running a stage, which serves
 *  notices and charges fees, is the same permission as running one by hand. */
@PermModule('rates')
@Controller('api/rates/recovery-schedule')
export class RecoveryScheduleController {
  constructor(private readonly svc: RecoveryScheduleService) {}

  @Get('rules') rules(@Council() c: string) { return this.svc.rules(c); }
  @Put('rules') @RequirePermission('rates.config')
  saveRules(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveRules(c, u || null, b || {}); }
  @Get('due') due(@Council() c: string, @Query('asAt') asAt?: string) { return this.svc.due(c, asAt); }
  @Post('run') @HttpCode(200) @RequirePermission('rates.writeoff')
  run(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.run(c, u || null, { asAt: b?.asAt }); }
  @Get('runs') runs(@Council() c: string) { return this.svc.runs(c); }
}
