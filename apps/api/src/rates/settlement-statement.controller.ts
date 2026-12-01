import { Body, Controller, Get, Header, Param, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { SettlementStatementService } from './settlement-statement.service';

/** Settlement statements worded for the council's state (M06 WP01.17). The
 *  printed form is HTML, and ?format=pdf makes it a PDF (common/pdf.interceptor). */
@PermModule('rates')
@Controller('api/rates/settlement')
export class SettlementStatementController {
  constructor(private readonly svc: SettlementStatementService) {}

  @Get('wording') wording(@Council() c: string, @Query('layout') l?: string) { return this.svc.wording(c, l); }
  @Put('wording') @RequirePermission('rates.config') saveWording(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveWording(c, u || null, b || {}); }
  @Get('assessments/:id') statement(@Council() c: string, @Param('id') id: string, @Query() q: any) { return this.svc.statement(c, id, { settlementDate: q.settlementDate, layout: q.layout, reference: q.reference }); }
  @Get('assessments/:id/print') @Header('Content-Type', 'text/html; charset=utf-8')
  print(@Council() c: string, @Param('id') id: string, @Query() q: any) { return this.svc.statementHtml(c, id, { settlementDate: q.settlementDate, layout: q.layout, reference: q.reference }); }
}
