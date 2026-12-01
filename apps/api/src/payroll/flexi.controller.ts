import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { FlexiService } from './flexi.service';

/** Flexi-time (M12 WF-B6). Reading needs People; schemes, assignment and
 *  settlement need payroll.approve. */
@PermModule('people')
@Controller('api/payroll/flexi')
export class FlexiController {
  constructor(private readonly svc: FlexiService) {}

  @Get('schemes') schemes(@Council() c: string) { return this.svc.schemes(c); }
  @Post('schemes') @HttpCode(200) @RequirePermission('payroll.approve') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveScheme(c, u || null, b || {}); }
  @Put('employees/:id') @RequirePermission('payroll.approve') assign(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.assign(c, u || null, id, b || {}); }
  @Get('employees/:id/balance') balance(@Council() c: string, @Param('id') id: string, @Query('asAt') asAt?: string) { return this.svc.balance(c, id, asAt); }
  @Get('employees/:id/settlements') settlements(@Council() c: string, @Param('id') id: string) { return this.svc.settlements(c, id); }
  @Post('settle') @HttpCode(200) @RequirePermission('payroll.approve') settle(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.settle(c, u || null, b || {}); }
}
