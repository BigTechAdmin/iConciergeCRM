import { Body, Controller, Delete, Get, Header, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { FinanceSetupService } from './finance-setup.service';

/** GL Setup (build 52, Changes v15): the fiscal year, the names of the four
 *  parts of the account number, and tracking categories. Reading is
 *  finance.view; changing the setup is finance.admin (periods and controls) or
 *  finance.coa (the chart of accounts and its tags). */
@PermModule('finance')
@Controller('api/finance/setup')
export class FinanceSetupController {
  constructor(private readonly svc: FinanceSetupService) {}

  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Put('settings') @RequirePermission('finance.admin') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u, b || {}); }
  @Get('years') years(@Council() c: string) { return this.svc.years(c); }
  @Post('years/:id/rebuild-periods') @RequirePermission('finance.admin') rebuild(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.rebuildPeriods(c, u, id, b || {}); }

  @Get('tracking') categories(@Council() c: string) { return this.svc.categories(c); }
  @Post('tracking/categories') @RequirePermission('finance.coa') saveCategory(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCategory(c, u, b || {}); }
  @Post('tracking/values') @RequirePermission('finance.coa') saveValue(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveValue(c, u, b || {}); }
  @Delete('tracking/values/:id') @RequirePermission('finance.coa') removeValue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.removeValue(c, u, id); }
  @Post('tracking/categories/:id/import') @RequirePermission('finance.coa') importValues(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.importValues(c, u, id, String(b?.source || '')); }
  @Get('tracking/rules') rules(@Council() c: string, @Query('accountId') a?: string) { return this.svc.rules(c, a); }
  @Post('tracking/rules') @RequirePermission('finance.coa') saveRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveRule(c, u, b || {}); }
  @Delete('tracking/rules/:id') @RequirePermission('finance.coa') removeRule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.removeRule(c, u, id); }
  @Get('tracking/fields') fields(@Council() c: string, @Query('accountId') a?: string, @Query('accountCode') code?: string, @Query('date') d?: string) { return this.svc.fieldsFor(c, a || null, code || null, d || null); }
  @Get('tracking/enquiry') enquiry(@Council() c: string, @Query() q: any) { return this.svc.enquiry(c, q); }
  @Get('tracking/enquiry.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="tracking-enquiry.csv"')
  enquiryCsv(@Council() c: string, @Query() q: any) { return this.svc.enquiryCsv(c, q); }
}
