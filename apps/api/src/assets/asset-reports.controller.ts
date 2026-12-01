import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { AssetReportsService } from './asset-reports.service';

/** The asset register's reports and import (M14). Under Assets: reading needs
 *  assets.view, importing needs assets.edit. */
@PermModule('assets')
@Controller('api/assets/reports')
export class AssetReportsController {
  constructor(private readonly svc: AssetReportsService) {}

  @Get('movement') movement(@Council() c: string, @Query() q: any) { return this.svc.movement(c, q || {}); }
  @Get('depreciation-by-type') depByType(@Council() c: string, @Query() q: any) { return this.svc.depreciationByType(c, q || {}); }
  @Get('depreciation-forecast') forecast(@Council() c: string, @Query() q: any) { return this.svc.forecast(c, q || {}); }
  @Get('register-by-class') byClass(@Council() c: string, @Query() q: any) { return this.svc.registerByClass(c, q || {}); }
  @Post('import') @HttpCode(200) importFile(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importFile(c, u || null, b || {}); }
  @Get('imports') imports(@Council() c: string) { return this.svc.imports(c); }
}
