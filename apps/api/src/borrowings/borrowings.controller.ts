import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { BorrowingsService } from './borrowings.service';

@PermModule('finance')
@Controller('api/borrowings')
export class BorrowingsController {
  constructor(private readonly svc: BorrowingsService) {}

  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.list(c, status); }
  /* M07 WP02.11, .12, .21, .23. Declared before ':id' so they are not read as one. */
  @Get('period-report') periodReport(@Council() c: string, @Query() q: any) { return this.svc.periodReport(c, q || {}); }
  @Get('interest-allocation') interestAllocation(@Council() c: string, @Query() q: any) { return this.svc.interestAllocation(c, q || {}); }
  @Get('debt-service-model') debtServiceModel(@Council() c: string, @Query('years') y?: string) { return this.svc.debtServiceModel(c, y ? Number(y) : 10); }
  @Post('raise-bills') @HttpCode(200) raiseBills(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.raiseBills(c, u || null, b || {}); }
  @Get('leases') leases(@Council() c: string) { return this.svc.leases(c); }
  @Get('leases/:id') lease(@Council() c: string, @Param('id') id: string) { return this.svc.lease(c, id); }
  @Post('leases') @HttpCode(200) saveLease(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveLease(c, u || null, b || {}); }
  @Post('leases/payments/:pid/pay') @HttpCode(200) payLease(@Council() c: string, @ActingUser() u: string | null, @Param('pid') pid: string, @Body() b: any) { return this.svc.payLease(c, u || null, pid, b || {}); }
  @Post(':id/drawdown') @HttpCode(200) drawdown(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.drawdown(c, u || null, id, b || {}); }
  @Put(':id/allocations') saveAllocations(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveAllocations(c, u || null, id, b || {}); }
  @Get('summary') summary(@Council() c: string) { return this.svc.summary(c); }
  @Get(':id') get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }
  @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b); }
  @Post('repayments/:rid/pay') pay(@Council() c: string, @ActingUser() u: string | null, @Param('rid') rid: string, @Body() b: any) { return this.svc.payRepayment(c, u || null, rid, b); }
}
