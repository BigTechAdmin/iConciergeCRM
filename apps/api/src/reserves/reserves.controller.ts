import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { XLSX_CONTENT_TYPE } from '../common/xlsx';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { ReservesService } from './reserves.service';

@PermModule('finance')
@Controller('api/reserves')
export class ReservesController {
  constructor(private readonly svc: ReservesService) {}

  @Get() list(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.list(c, yearId); }
  @Get('reconciliation') recon(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.reconciliation(c, yearId); }
  @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b); }
  @Post('transfer-between') @HttpCode(200) transferBetween(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.transferBetween(c, u || null, b || {}); }
  @Put('budget') saveBudget(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveBudget(c, u || null, b || {}); }
  @Get('statement') statement(@Council() c: string, @Query('yearId') y?: string) { return this.svc.statement(c, y); }
  @Get('statement.xlsx') async statementXlsx(@Council() c: string, @Query('yearId') y: string | undefined, @Res() res: Response) {
    res.setHeader('Content-Type', XLSX_CONTENT_TYPE); res.setHeader('Content-Disposition', 'attachment; filename="reserves-statement.xlsx"'); res.send(await this.svc.statementXlsx(c, y));
  }
  @Post(':id/interest') @HttpCode(200) interest(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.allocateInterest(c, u || null, id, b || {}); }
  @Post(':id/transfer') transfer(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.transfer(c, u || null, id, b); }
}
