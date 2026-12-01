import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { InvestmentsService } from './investments.service';

@PermModule('finance')
@Controller('api/investments')
export class InvestmentsController {
  constructor(private readonly svc: InvestmentsService) {}
  @Get('maturing') maturing(@Council() c: string, @Query('days') d?: string) { return this.svc.maturing(c, d ? Number(d) : 30); }

  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.list(c, status); }
  @Get('report') report(@Council() c: string, @Query('asAt') asAt?: string) { return this.svc.report(c, asAt); }
  @Get(':id') get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }
  @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b); }
  @Post(':id/interest') interest(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.recordInterest(c, u || null, id, b); }
  @Patch(':id/close') close(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.close(c, u || null, id, b); }
}
