import { Body, Controller, Get, Header, HttpCode, Param, Post, Put } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { LinearAssetsService } from './linear-assets.service';

/** Road and linear asset detail, and revaluing a class from a sheet (the Lockhart demonstration, 12 November). */
@PermModule('assets')
@Controller('api/assets')
export class LinearAssetsController {
  constructor(private readonly svc: LinearAssetsService) {}

  @Get(':id/linear') linear(@Council() c: string, @Param('id') id: string) { return this.svc.linear(c, id); }
  @Put(':id/linear') saveLinear(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveLinear(c, u || null, id, b || {}); }
  @Get('classes/:classId/revaluation-sheet') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="revaluation-sheet.csv"')
  sheet(@Council() c: string, @Param('classId') classId: string) { return this.svc.sheet(c, classId); }
  @Post('revaluation-import') @HttpCode(200) importSheet(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importSheet(c, u || null, b || {}); }
}
