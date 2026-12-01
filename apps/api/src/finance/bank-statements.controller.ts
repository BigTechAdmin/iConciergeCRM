import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { BankStatementsService } from './bank-statements.service';

/** Bank statement files and bank rules (M08 WP07.05, WP07.12). Reading is
 *  Financials access; loading a statement, applying the rules (which posts
 *  journals) and changing a rule need finance.edit. */
@PermModule('finance')
@Controller('api/finance')
export class BankStatementsController {
  constructor(private readonly svc: BankStatementsService) {}

  @Get('bank-rules') rules(@Council() c: string) { return this.svc.rules(c); }
  @Put('bank-rules') @RequirePermission('finance.edit') saveRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveRule(c, u || null, b || {}); }
  @Post('bank-rec/:id/statement-preview') @HttpCode(200) preview(@Council() c: string, @Param('id') id: string, @Body() b: any) { return this.svc.preview(c, id, b || {}); }
  @Post('bank-rec/:id/statement-upload') @RequirePermission('finance.edit') upload(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.upload(c, u || null, id, b || {}); }
  @Get('bank-rec/:id/statement-files') files(@Council() c: string, @Param('id') id: string) { return this.svc.files(c, id); }
  @Post('bank-rec/:id/apply-rules') @HttpCode(200) @RequirePermission('finance.edit') applyRules(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.applyRules(c, u || null, id); }
}
