import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { AwardEngineService } from './award-engine.service';

/** The award engine's settings (M12). Reading and claiming need People;
 *  rule sets, the allowance catalogue, approving higher duties and the banks
 *  need payroll.approve. */
@PermModule('people')
@Controller('api/payroll/engine')
export class AwardEngineController {
  constructor(private readonly svc: AwardEngineService) {}

  @Get('rule-sets') sets(@Council() c: string) { return this.svc.sets(c); }
  @Get('rule-sets/:date') setRules(@Council() c: string, @Param('date') d: string) { return this.svc.setRules(c, d); }
  @Post('rule-sets') @HttpCode(200) @RequirePermission('payroll.approve') createSet(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createSet(c, u || null, b || {}); }
  @Put('rule-sets/:date/rules') @RequirePermission('payroll.approve') editRule(@Council() c: string, @ActingUser() u: string | null, @Param('date') d: string, @Body() b: any) { return this.svc.editSetRule(c, u || null, d, b || {}); }
  @Post('rule-sets/:date/submit') @HttpCode(200) @RequirePermission('payroll.approve') submit(@Council() c: string, @ActingUser() u: string | null, @Param('date') d: string, @Body() b: any) { return this.svc.submitSet(c, u || null, d, b || {}); }
  @Post('rule-sets/:date/decide') @HttpCode(200) @RequirePermission('payroll.approve') decide(@Council() c: string, @ActingUser() u: string | null, @Param('date') d: string, @Body() b: any) { return this.svc.approveSet(c, u || null, d, b || {}); }
  @Get('allowances') allowances(@Council() c: string) { return this.svc.allowanceTypes(c); }
  @Post('allowances') @HttpCode(200) @RequirePermission('payroll.approve') saveAllowance(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveAllowanceType(c, u || null, b || {}); }
  @Get('employees/:id/allowances') empAllowances(@Council() c: string, @Param('id') id: string) { return this.svc.employeeAllowances(c, id); }
  @Post('employee-allowances') @HttpCode(200) @RequirePermission('payroll.approve') addEmpAllowance(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.addEmployeeAllowance(c, u || null, b || {}); }
  @Get('scenarios') scenarios(@Council() c: string) { return this.svc.scenarios(c); }
  @Post('scenarios') @HttpCode(200) @RequirePermission('payroll.approve') saveScenario(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveScenario(c, u || null, b || {}); }
  @Post('scenarios/run-all') @HttpCode(200) runAll(@Council() c: string, @ActingUser() u: string | null) { return this.svc.runAllScenarios(c, u || null); }
  @Get('scenarios/report') @Header('Content-Type', 'text/html; charset=utf-8') report(@Council() c: string, @ActingUser() u: string | null) { return this.svc.scenarioReport(c, u || null); }
  @Post('scenarios/:id/run') @HttpCode(200) runScenario(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.runScenario(c, u || null, id); }
  @Get('custom-rules') customRules(@Council() c: string) { return this.svc.customRules(c); }
  @Post('custom-rules') @HttpCode(200) @RequirePermission('payroll.approve') saveCustomRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCustomRule(c, u || null, b || {}); }
  @Post('custom-rules/:id/decide') @HttpCode(200) @RequirePermission('payroll.approve') decideCustomRule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideCustomRule(c, u || null, id, b || {}); }
  @Get('pay-rate-schedules') rateSchedules(@Council() c: string) { return this.svc.rateSchedules(c); }
  @Get('pay-rate-schedules/:date') scheduleRates(@Council() c: string, @Param('date') d: string) { return this.svc.scheduleRates(c, d); }
  @Post('pay-rate-schedules') @HttpCode(200) @RequirePermission('payroll.approve') createRateSchedule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createRateSchedule(c, u || null, b || {}); }
  @Post('pay-rate-schedules/:date/approve') @HttpCode(200) @RequirePermission('payroll.approve') approveRateSchedule(@Council() c: string, @ActingUser() u: string | null, @Param('date') d: string) { return this.svc.approveRateSchedule(c, u || null, d); }
  @Get('instruments') instrumentNames(@Council() c: string) { return this.svc.instrumentNames(c); }
  @Get('employees/:id/instruments') empInstruments(@Council() c: string, @Param('id') id: string) { return this.svc.employeeInstruments(c, id); }
  @Post('employee-instruments') @HttpCode(200) @RequirePermission('payroll.approve') saveEmpInstrument(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveEmployeeInstrument(c, u || null, b || {}); }
  @Get('timesheets/:id/claims') claims(@Council() c: string, @Param('id') id: string) { return this.svc.claims(c, id); }
  @Post('claims') @HttpCode(200) addClaim(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.addClaim(c, u || null, b || {}); }
  @Put('timesheets/:id/toil') setToil(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setOvertimeAsToil(c, u || null, id, b || {}); }
  @Get('higher-duties') hd(@Council() c: string, @Query() q: any) { return this.svc.higherDuties(c, q || {}); }
  @Post('higher-duties') @HttpCode(200) requestHd(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.requestHigherDuties(c, u || null, b || {}); }
  @Post('higher-duties/:id/decide') @HttpCode(200) @RequirePermission('payroll.approve') decideHd(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideHigherDuties(c, u || null, id, b || {}); }
  @Put('employees/:id/work-pattern') @RequirePermission('payroll.approve') pattern(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveWorkPattern(c, u || null, id, b || {}); }
  @Post('banks/expire') @HttpCode(200) @RequirePermission('payroll.approve') expire(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.expireBanks(c, u || null, b || {}); }
  @Post('banks/payout') @HttpCode(200) @RequirePermission('payroll.approve') payout(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.payoutBank(c, u || null, b || {}); }
}
