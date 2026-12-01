import { Body, Controller, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, RequirePermission } from '../auth/auth.decorators';
import { FieldService } from './field.service';

/** Field inspections (ML-27). field.view is the door: the work list is the
 *  officer's own, and what a capture may do is decided by the module it files
 *  into. */
@Controller('api/field')
export class FieldController {
  constructor(private readonly svc: FieldService) {}
  @RequirePermission('field.view') @Get('worklist') worklist(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any) { return this.svc.worklist(c, u || null, me?.permissions || []); }
  @RequirePermission('field.view') @Post('sync') @HttpCode(200) sync(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) { return this.svc.sync(c, u || null, b || {}, me?.permissions || []); }
  @RequirePermission('field.view') @Get('captures') captures(@Council() c: string, @Query() q: any) { return this.svc.captures(c, q || {}); }
  @RequirePermission('field.view') @Get('captures/:id/photos/:n') async photo(@Council() c: string, @Param('id') id: string, @Param('n') n: string, @Res() res: Response) {
    const p = await this.svc.photo(c, id, Number(n));
    res.setHeader('Content-Type', p.content_type); res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(p.data);
  }
  @RequirePermission('field.view') @Post('captures/:id/filed') @HttpCode(200) filed(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.markFiled(c, u || null, id); }
}
